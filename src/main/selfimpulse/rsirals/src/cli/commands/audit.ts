/**
 * `rsirals audit` — hash-chain integrity verification and tail views over the
 * append-only audit log. Fail-closed: broken chains exit with code 3.
 */
import { parseArgs } from '../../core/utils/args.js';
import { HashChainedAuditLog, JsonlAppendSink } from '../../safety/index.js';
import { loadCliConfig } from '../bootstrap.js';
import { usageError, verifyError, EXIT_OK, EXIT_VERIFY } from '../errors.js';
import { makeIo } from '../io.js';

export const AUDIT_HELP = `rsirals audit — verify and inspect the tamper-evident audit log

Usage:
  rsirals audit verify [--file audit.jsonl] [--json]     (exit 3 on broken chain)
  rsirals audit tail [--limit 10] [--json]

Options:
  --file <path>    Audit log file (default: <data-dir>/audit.jsonl).
  --data-dir       Data directory (default from config).
  --config         Config file.
  --limit <n>      Tail length (default 10).
  --json           Machine-readable output.
  -h, --help       This help.

The log is hash-chained (prevHash → hash → HMAC signature) with periodic
Merkle anchors; verify() replays the chain and reports the first break.`;

export async function cmdAudit(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const parsed = parseArgs(rest, {
    known: ['file', 'limit', 'data-dir', 'config', 'json', 'help'],
    valueFlags: ['file', 'limit', 'data-dir', 'config'],
    numberFlags: ['limit'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help || !sub) {
    io.write(AUDIT_HELP);
    if (!sub) throw usageError('rsirals audit requires a subcommand: verify | tail');
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const file = typeof parsed.flags.file === 'string'
    ? parsed.flags.file
    : `${loaded.config.store.dataDir}/audit.jsonl`;

  // Build a file-backed log over the same sink; verifyChain() replays the
  // full stored chain (prevHash linkage, hash recompute, HMAC signatures).
  const fileLog = new HashChainedAuditLog(
    { secret: process.env.RSIRALS_AUDIT_SECRET ?? 'rsirals-dev-signing-secret-change-me' },
    new JsonlAppendSink(file),
  );

  if (sub === 'verify') {
    const result = await fileLog.verifyChain();
    if (!result.ok) {
      io.print({ command: 'audit verify', ok: false, checked: result.checked, error: result.error });
      return EXIT_VERIFY;
    }
    io.print({ command: 'audit verify', ok: true, checked: result.checked });
    return EXIT_OK;
  }
  if (sub === 'tail') {
    const limit = typeof parsed.flags.limit === 'number' ? parsed.flags.limit : 10;
    const events = await fileLog.readFrom(0, 10_000);
    const tail = events.slice(-limit).map((e) => ({
      id: e.id,
      seq: e.seq,
      kind: e.kind,
      action: e.action?.name,
      outcome: e.outcome,
      reason: e.reason,
      at: new Date(e.timestamp).toISOString(),
    }));
    io.print({ command: 'audit tail', file, count: tail.length, events: tail });
    return EXIT_OK;
  }
  throw verifyError(`unknown subcommand '${sub}' (see rsirals audit --help)`);
}
