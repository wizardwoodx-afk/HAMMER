/**
 * `rsirals doctor` — health/config check: config validity, data-dir
 * writability, store readability, model client health, audit chain, archive
 * integrity, harness validity. Exit 0 healthy / 1 degraded.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../../core/utils/args.js';
import { validateHarness } from '../../agent/index.js';
import { HashChainedAuditLog, JsonlAppendSink } from '../../safety/index.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { EXIT_OK, EXIT_RUNTIME } from '../errors.js';
import { makeIo } from '../io.js';

export const DOCTOR_HELP = `rsirals doctor — health and configuration check

Usage:
  rsirals doctor [--data-dir ./data] [--config rsirals.config.json] [--json]

Checks:
  config          Config parses and validates (Zod schema).
  data-dir        Data directory exists and is writable.
  stores          JSONL stores readable (episodes/skills).
  model-clients   Each configured client answers its health probe.
  harness         Agent harness definition validates.
  audit           Audit chain verifies (warning when the file is absent).
  archive         Variant archive integrity (when present).

Exit codes: 0 healthy, 1 degraded or check failures.`;

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function cmdDoctor(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['data-dir', 'config', 'json', 'help'],
    valueFlags: ['data-dir', 'config'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DOCTOR_HELP);
    return EXIT_OK;
  }
  const checks: DoctorCheck[] = [];

  // 1. Config.
  let loaded;
  try {
    loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
    checks.push({ name: 'config', ok: true, detail: `schemaVersion=${loaded.config.schemaVersion} models=${loaded.config.models.length}` });
  } catch (err) {
    checks.push({ name: 'config', ok: false, detail: err instanceof Error ? err.message : String(err) });
    return finish(checks, io);
  }

  const dataDir = path.resolve(typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : loaded.config.store.dataDir);

  // 2. Data dir.
  try {
    await fs.mkdir(dataDir, { recursive: true });
    const probe = path.join(dataDir, '.doctor-write-probe');
    await fs.writeFile(probe, 'ok', 'utf8');
    await fs.unlink(probe);
    checks.push({ name: 'data-dir', ok: true, detail: dataDir });
  } catch (err) {
    checks.push({ name: 'data-dir', ok: false, detail: err instanceof Error ? err.message : String(err) });
    return finish(checks, io);
  }

  // 3-6. Agent-backed checks (offline model so doctor never needs API keys).
  const { agent } = await createAgentForCli(loaded, { dataDir, offline: true });
  try {
    await agent.start();

    const [episodes, skills] = await Promise.all([
      agent.l1.episodeIndex.size,
      agent.l1.registry.count(),
    ]);
    checks.push({ name: 'stores', ok: true, detail: `episodes=${episodes} skills=${skills}` });

    const health = await agent.model.health();
    checks.push({ name: 'model-clients', ok: health.ok, detail: `${agent.model.id}(${agent.model.model}): ${health.detail ?? health.ok ? 'ok' : 'unhealthy'}` });

    try {
      validateHarness(agent.harness);
      checks.push({ name: 'harness', ok: true, detail: `id=${agent.harness.id} v${agent.harness.version} tools=${agent.harness.toolAllowlist.length}` });
    } catch (err) {
      checks.push({ name: 'harness', ok: false, detail: err instanceof Error ? err.message : String(err) });
    }

    // Audit chain (file-backed; missing file is a warning, not a failure).
    const auditFile = path.join(dataDir, 'audit.jsonl');
    let auditLines = 0;
    try {
      const text = await fs.readFile(auditFile, 'utf8');
      auditLines = text.split('\n').filter((l) => l.trim()).length;
    } catch {
      /* absent file */
    }
    if (auditLines === 0) {
      checks.push({ name: 'audit', ok: true, detail: 'no audit log yet (empty chain is valid)' });
    } else {
      const fileLog = new HashChainedAuditLog(
        { secret: process.env.RSIRALS_AUDIT_SECRET ?? 'rsirals-dev-signing-secret-change-me' },
        new JsonlAppendSink(auditFile),
      );
      const result = await fileLog.verifyChain();
      checks.push({ name: 'audit', ok: result.ok, detail: result.ok ? `chain verified (${result.checked} events)` : result.error ?? 'chain broken' });
    }

    // Archive integrity (when present).
    const evolution = agent.evolution;
    if (evolution) {
      try {
        const integrity = await evolution.archive.verifyIntegrity();
        checks.push({ name: 'archive', ok: integrity.ok, detail: integrity.ok ? `${integrity.checked} records verified` : integrity.error ?? 'archive broken' });
      } catch (err) {
        checks.push({ name: 'archive', ok: false, detail: err instanceof Error ? err.message : String(err) });
      }
    } else {
      checks.push({ name: 'archive', ok: true, detail: 'evolution disabled (no dataDir)' });
    }
  } finally {
    await agent.shutdown();
  }
  return finish(checks, io);
}

function finish(checks: DoctorCheck[], io: ReturnType<typeof makeIo>): number {
  const failed = checks.filter((c) => !c.ok);
  io.print({
    command: 'doctor',
    healthy: failed.length === 0,
    checks,
  });
  return failed.length === 0 ? EXIT_OK : EXIT_RUNTIME;
}
