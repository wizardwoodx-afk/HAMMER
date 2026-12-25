/**
 * `rsirals status` — one-shot agent status snapshot: harness version, episode
 * and skill counts, L4 champion, gate decisions, session/queue state and the
 * improvement controller's current decision (what/when/how). Read-only.
 */
import { promises as fs } from 'node:fs';
import { parseArgs } from '../../core/utils/args.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { RecursiveImprovementController, defaultL1Runner, defaultL2Runner, defaultL3Runner, defaultL4Runner } from '../../agent/index.js';
import { usageError, EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const STATUS_HELP = `rsirals status — agent status snapshot (read-only)

Usage:
  rsirals status [--data-dir ./data] [--profile <id>] [--config <file>] [--json]

Fields:
  harness          id + version + allowlisted tool count.
  l1               episode count, skill count.
  evolution        enabled + champion variant id (null when disabled).
  gateDecisions    safety-gate evaluations recorded in this process.
  nextDecision     the improvement controller's what/when/how right now.`;

export async function cmdStatus(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['data-dir', 'profile', 'config', 'json', 'help'],
    valueFlags: ['data-dir', 'profile', 'config'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(STATUS_HELP);
    return EXIT_OK;
  }
  const profileId = typeof parsed.flags.profile === 'string' ? parsed.flags.profile : undefined;
  if (profileId !== undefined && !['research-agent', 'coding-agent', 'ops-agent'].includes(profileId)) {
    throw usageError(`unknown profile '${profileId}' (known: research-agent, coding-agent, ops-agent)`);
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const dataDir = typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : loaded.config.store.dataDir;
  await fs.mkdir(dataDir, { recursive: true });
  const { agent, profile } = await createAgentForCli(loaded, { dataDir, offline: true, profileId });
  try {
    await agent.start();
    const status = await agent.status();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      runners: {
        l1: defaultL1Runner({ agent, gate: agent.gate }),
        l2: defaultL2Runner({ agent, gate: agent.gate }),
        l3: defaultL3Runner({ agent, gate: agent.gate }),
        l4: defaultL4Runner({ agent, gate: agent.gate }),
      },
    });
    const decision = controller.decideNext();
    io.print({
      command: 'status',
      dataDir,
      profile: { id: profile.id, label: profile.label },
      harness: { id: agent.harness.id, version: agent.harness.version, tools: agent.harness.toolAllowlist.length },
      l1: { episodes: status.episodes, skills: status.skills },
      evolution: { enabled: status.evolutionEnabled, championId: status.championId },
      gateDecisions: status.gateDecisions,
      nextDecision: { layer: decision.layer, what: decision.what, when: decision.when, how: decision.how, score: decision.score },
    });
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
