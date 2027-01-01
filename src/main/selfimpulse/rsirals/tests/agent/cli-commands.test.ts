/**
 * CLI spec for the new commands: `status` (read-only snapshot), `improve`
 * (auto + single-layer cycles with provenance), `explain` (skill/episode/
 * variant/latest provenance). All offline.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../src/cli/main.js';
import { EXIT_OK, EXIT_RUNTIME, EXIT_USAGE } from '../../src/cli/errors.js';
import { makeAgentWorld } from './helpers.js';

function dataDirFlag(dir: string): string[] {
  return ['--data-dir', dir, '--json'];
}

describe('rsirals status / improve / explain', () => {
  it('help and usage errors for the new commands', async () => {
    expect(await main(['help', 'status'])).toBe(EXIT_OK);
    expect(await main(['help', 'improve'])).toBe(EXIT_OK);
    expect(await main(['help', 'explain'])).toBe(EXIT_OK);
    expect(await main(['improve'])).toBe(EXIT_USAGE);
    expect(await main(['improve', 'l9'])).toBe(EXIT_USAGE);
    expect(await main(['explain'])).toBe(EXIT_USAGE);
    expect(await main(['explain', 'wat', 'x'])).toBe(EXIT_USAGE);
    expect(await main(['status', '--profile', 'nope-agent'])).toBe(EXIT_USAGE);
  });

  it('status prints the snapshot with the next improvement decision', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-cli-status-'));
    expect(await main(['status', ...dataDirFlag(dir)])).toBe(EXIT_OK);
  });

  it('improve auto runs bounded cycles through the gate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-cli-improve-'));
    expect(await main(['improve', 'auto', ...dataDirFlag(dir)])).toBe(EXIT_OK);
    // Single-layer mode always exits 0 (explicit request, not autonomous).
    expect(await main(['improve', 'l1', ...dataDirFlag(dir)])).toBe(EXIT_OK);
  }, 30_000);

  it('explain resolves a real skill and reports not-found honestly (exit 1)', async () => {
    const { agent } = await makeAgentWorld();
    await agent.start();
    const skill = await agent.l1.registry.createManual(
      { name: 'explain-cli-skill', description: 'Skill the CLI explain spec reads.', trigger: 'explain CLI spec', tags: ['spec'] },
      '# Explain CLI\n\n1. Read. 2. Explain. 3. Exit.',
    );
    await agent.runTask({ taskType: 'spec', input: 'events task: hello' });
    await agent.shutdown();

    expect(await main(['explain', 'skill', skill.id, ...dataDirFlag(agent['dataDir'] as string)])).toBe(EXIT_OK);
    expect(await main(['explain', 'episode', 'ep-does-not-exist', ...dataDirFlag(agent['dataDir'] as string)])).toBe(EXIT_RUNTIME);
    expect(await main(['explain', 'latest', ...dataDirFlag(agent['dataDir'] as string)])).toBe(EXIT_OK);
  }, 30_000);
});
