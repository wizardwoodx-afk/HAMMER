/** RsiralsSystem: composition, start/stop lifecycle, health, FinOps wiring. */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RsiralsSystem, VERSION_PINS } from '../../src/infra/runtime/system.js';
import { EventBus } from '../../src/core/eventbus/index.js';
import { RsiralsConfigSchema } from '../../src/core/config/index.js';
import type { Sandbox } from '../../src/core/agent/ports.js';

const stubSandbox: Sandbox = {
  pathAllowed: () => true,
  run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, killedByPolicy: false, durationMs: 0 }),
};

function makeSystem(dir: string): RsiralsSystem {
  const config = RsiralsConfigSchema.parse({
    runId: 'test-run',
    store: { backend: 'jsonl', dataDir: dir, fsyncPerAppend: false, rotationBytes: 1024 * 1024 },
    models: [
      { id: 'primary', provider: 'local', model: 'fake-model' },
      { id: 'backup', provider: 'anthropic', model: 'claude-haiku-4', apiKeyEnvVar: 'RSIRALS_TEST_KEY' },
    ],
    telemetry: { enabled: false },
  });
  return new RsiralsSystem({
    config,
    sandbox: stubSandbox,
    eventBus: new EventBus({ async: false }),
    budgets: [{ scope: '*', dimension: 'total', limitUsd: 1000 }],
  });
}

describe('RsiralsSystem', () => {
  it('assembles stores, clients, tools, scheduler and health', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-sys-'));
    const sys = makeSystem(dir);
    await sys.start();
    expect(sys.runId).toBe('test-run');
    expect(sys.clients.length).toBe(2);
    expect(sys.clientsById.get('primary')!.model).toBe('fake-model');
    // stores usable
    await sys.stores.episodes.put({ id: 'e1' });
    expect(await sys.stores.episodes.get('e1')).toEqual({ id: 'e1' });
    // tool registry wired with builtins
    expect(sys.tools.names()).toContain('fs.read_file');
    expect(sys.tools.names()).toContain('exec.run');
    expect(sys.tools.names()).toContain('http.fetch');
    // router + finops wired
    expect(sys.router.describe().length).toBe(2);
    expect(sys.finops.budgetStatuses()[0]!.budget).toBe('total:*');
    // default maintenance job registered
    expect(sys.scheduler.scheduledJobs().map((j) => j.job)).toContain('maintenance.snapshot');
    // health: all probes healthy (local client ok, anthropic needs env key → degraded at worst)
    const health = await sys.health.runAll();
    expect(health.status).not.toBe('unhealthy');
    const names = health.checks.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['stores', 'model-clients', 'scheduler', 'finops']));
    // status snapshot
    const status = sys.status();
    expect(status.uptimeMs).toBeGreaterThanOrEqual(0);
    expect(status.clients).toEqual(['primary(fake-model)', 'backup(claude-haiku-4)']);
    expect(status.versionPins.zod).toBe(VERSION_PINS.zod);
    // events flow through the pipeline (no crash on publish)
    expect(sys.pipeline.stats().processed).toBe(0);
    sys.eventBus.publish('l1.error', { msg: 'x' }, { skipValidation: true });
    expect(sys.pipeline.stats().processed).toBe(1);
    // graceful shutdown closes stores
    await sys.shutdown();
    expect(existsSync(path.join(dir, 'l1', 'episodes.jsonl'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('ledger records cost when the fake client is used through the router', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-sys-'));
    const sys = makeSystem(dir);
    await sys.start();
    const res = await sys.router.complete([{ role: 'user', content: 'hello' }]);
    expect(res.text).toContain('echo');
    // cost ledger got a 'fake' purpose entry (FakeModelClient records directly)
    expect(sys.ledger.all().length).toBeGreaterThanOrEqual(1);
    const report = sys.finops.report();
    expect(report.totalCostUsd).toBeGreaterThanOrEqual(0);
    expect(sys.metrics.snapshot().length).toBeGreaterThanOrEqual(0);
    await sys.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it('aborts scheduling on external shutdown signal', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-sys-'));
    const ctrl = new AbortController();
    const config = RsiralsConfigSchema.parse({
      runId: 'sig-run',
      store: { backend: 'jsonl', dataDir: dir, fsyncPerAppend: false },
      models: [{ id: 'primary', provider: 'local', model: 'fake-model' }],
    });
    const sys = new RsiralsSystem({ config, sandbox: stubSandbox, eventBus: new EventBus(), signal: ctrl.signal });
    await sys.start();
    ctrl.abort();
    // The abort handler runs shutdown asynchronously (flush + close of every
    // store); poll for its completion instead of assuming a fixed latency.
    await vi.waitFor(() => expect(sys.status().uptimeMs).toBe(0), { timeout: 5_000, interval: 10 });
    rmSync(dir, { recursive: true, force: true });
  });
});
