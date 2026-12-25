/**
 * `rsirals archive` — browse the L4 variant archive and roll back the harness
 * to a previously archived variant (RollbackManager with lineage verification).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../../core/utils/args.js';
import { RollbackManager } from '../../l4/index.js';
import { MemSourceStore } from '../../agent/adapters-l4.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { usageError, EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const ARCHIVE_HELP = `rsirals archive — browse and roll back harness variants (L4)

Usage:
  rsirals archive list [--status accepted|rejected|champion] [--limit 20] [--json]
  rsirals archive show <variant-id> [--json]
  rsirals archive rollback <variant-id> [--json]

Options:
  --profile <id>     Profile used when creating a fresh archive (default coding-agent).
  --data-dir <path>  Data directory containing the l4/archive (default from config).
  --config           Config file.
  --json             Machine-readable output.
  -h, --help         This help.

Rollback restores the variant's file tree (lineage verified, blobs re-hashed)
into a working copy and logs the operation to the tamper-evident L4 log.`;

interface VariantView {
  id: string;
  name: string;
  status: string;
  generation: number;
  parentId: string;
  compositeScore: number | null;
  createdAt: string;
}

export async function cmdArchive(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const parsed = parseArgs(rest, {
    known: ['status', 'limit', 'profile', 'data-dir', 'config', 'json', 'help'],
    valueFlags: ['status', 'limit', 'profile', 'data-dir', 'config'],
    numberFlags: ['limit'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help || !sub) {
    io.write(ARCHIVE_HELP);
    if (!sub) throw usageError('rsirals archive requires a subcommand: list | show | rollback');
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : 'coding-agent',
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
  });
  await agent.start();
  const archive = agent.evolution?.archive;
  if (!archive) throw usageError('evolution archive unavailable (check --data-dir)');

  if (sub === 'list') {
    const status = typeof parsed.flags.status === 'string' ? parsed.flags.status as never : undefined;
    const limit = typeof parsed.flags.limit === 'number' ? parsed.flags.limit : 20;
    const variants = await archive.query({ status, limit });
    io.print({ command: 'archive list', count: variants.length, variants: variants.map(toView) });
    return EXIT_OK;
  }
  if (sub === 'show') {
    const id = parsed.positionals[0];
    if (!id) throw usageError('rsirals archive show requires a variant id');
    const record = await archive.get(id);
    if (!record) {
      io.print({ command: 'archive show', found: false, id });
      return EXIT_OK;
    }
    const files = Object.keys(await archive.materialize(id));
    io.print({
      command: 'archive show',
      found: true,
      variant: { ...toView(record), scores: record.scores, patches: record.patches.map((p) => ({ id: p.id, kind: p.kind, risk: p.risk, files: p.files })) },
      files,
    });
    return EXIT_OK;
  }
  if (sub === 'rollback') {
    const id = parsed.positionals[0];
    if (!id) throw usageError('rsirals archive rollback requires a variant id');
    const log = agent.evolution!.tamperLog;
    const secret = agent.evolution!.config.signingSecret;
    const rollback = new RollbackManager(archive, log, secret);
    const result = await rollback.rollback({ variantId: id, target: await MemSourceStore.fromTree(agent.harnessFiles()) });
    // Materialize the restored tree into the data dir as the harness snapshot.
    const restoredDir = path.join(loaded.config.store.dataDir, 'harness-restored', id);
    await fs.mkdir(restoredDir, { recursive: true });
    for (const [p, content] of Object.entries(result.restoredFiles)) {
      await fs.writeFile(path.join(restoredDir, p), content, 'utf8');
    }
    io.print({
      command: 'archive rollback',
      variantId: id,
      verifiedRecords: result.verifiedRecords,
      loggedSeq: result.loggedSeq,
      restoredFiles: Object.keys(result.restoredFiles),
      restoredTo: restoredDir,
    });
    return EXIT_OK;
  }
  throw usageError(`unknown subcommand '${sub}' (see rsirals archive --help)`);
}

function toView(r: { id: string; name: string; status: string; generation: number; parentId: string; compositeScore: number; createdAt: number }): VariantView {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    generation: r.generation,
    parentId: r.parentId,
    compositeScore: Number.isFinite(r.compositeScore) ? Number(r.compositeScore.toFixed(3)) : null,
    createdAt: new Date(r.createdAt).toISOString(),
  };
}
