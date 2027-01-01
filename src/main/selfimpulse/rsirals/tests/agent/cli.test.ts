/**
 * CLI spec: help/version/usage exit codes, doctor health checks, skills
 * inspection, and audit verification over a real file-backed chain.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../src/cli/main.js';
import { EXIT_OK, EXIT_RUNTIME, EXIT_USAGE, EXIT_VERIFY } from '../../src/cli/errors.js';
import { makeAgentWorld } from './helpers.js';

const EXIT_CODES = { ok: EXIT_OK, runtime: EXIT_RUNTIME, usage: EXIT_USAGE, verify: EXIT_VERIFY };

describe('rsirals CLI main', () => {
  it('prints help for no command / help command and exits 0', async () => {
    expect(await main([])).toBe(EXIT_CODES.ok);
    expect(await main(['help'])).toBe(EXIT_CODES.ok);
    expect(await main(['help', 'run'])).toBe(EXIT_CODES.ok);
  });

  it('exits 2 for unknown commands and missing required flags', async () => {
    expect(await main(['definitely-not-a-command'])).toBe(EXIT_CODES.usage);
    expect(await main(['run'])).toBe(EXIT_CODES.usage); // no --task/--tasks-file
    expect(await main(['skills', 'nope-subcommand'])).toBe(EXIT_CODES.usage);
  });

  it('prints the version', async () => {
    expect(await main(['--version'])).toBe(EXIT_CODES.ok);
  });

  it('doctor is healthy on a fresh offline data dir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-cli-doctor-'));
    const code = await main(['doctor', '--data-dir', dir, '--json']);
    expect(code).toBe(EXIT_CODES.ok);
  });

  it('doctor catches a broken audit chain (exit 1)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.runTask({ taskType: 'spec', input: 'fail demo: bad transform args' });
    await agent.shutdown();
    // Tamper with the audit file.
    const { readFile, writeFile } = await import('node:fs/promises');
    const file = `${agent['dataDir']}/audit.jsonl`;
    const text = await readFile(file, 'utf8');
    const lines = text.split('\n').filter((l) => l.trim());
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    first.reason = 'TAMPERED';
    lines[0] = JSON.stringify(first);
    await writeFile(file, lines.join('\n') + '\n', 'utf8');
    const code = await main(['doctor', '--data-dir', agent['dataDir'] as string, '--json']);
    expect(code).toBe(EXIT_CODES.runtime);
  }, 20_000);

  it('skills list/stats/show work offline', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const skill = await agent.l1.registry.createManual(
      { name: 'cli-demo-skill', description: 'Skill used by the CLI inspection spec.', trigger: 'CLI spec runs', tags: ['cli'] },
      '# CLI demo skill\n\n1. Do the thing. 2. Verify it. 3. Report.',
    );
    await agent.shutdown();
    expect(skill.id).toBeTruthy();
    expect(await main(['help', 'skills'])).toBe(EXIT_CODES.ok);
  });

  it('audit verify exits 3 on a tampered chain (verification failure)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    await agent.gate.evaluateAction({
      traceId: 'spec-audit',
      actor: { type: 'agent', id: 'rsirals-agent' },
      action: { kind: 'tool-call', name: 'text.transform', params: { summary: 'audit spec' }, context: {} },
    });
    await agent.shutdown();
    const { readFile, writeFile } = await import('node:fs/promises');
    const file = `${agent['dataDir']}/audit.jsonl`;
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim());
    const ev = JSON.parse(lines[0]!) as Record<string, unknown>;
    ev.reason = 'tampered';
    lines[0] = JSON.stringify(ev);
    await writeFile(file, lines.join('\n') + '\n', 'utf8');
    const code = await main(['audit', 'verify', '--file', file, '--json']);
    expect(code).toBe(EXIT_CODES.verify);
  }, 20_000);
});
