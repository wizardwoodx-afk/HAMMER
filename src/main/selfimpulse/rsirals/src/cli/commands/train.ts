/**
 * `rsirals train` — run L2 SAGE training epochs (rollouts → GRPO advantages
 * → policy-update artifacts) driven by the RecursiveImprovementController.
 */
import { parseArgs } from '../../core/utils/args.js';
import {
  RecursiveImprovementController,
  defaultL2Runner,
  defaultL1Runner,
  defaultL3Runner,
  defaultL4Runner,
} from '../../agent/index.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const TRAIN_HELP = `rsirals train — L2 SAGE training epochs over seeded tasks

Usage:
  rsirals train [--profile coding-agent] [--data-dir ./data] [--cycles 1] [--json]

Options:
  --profile <id>       Agent profile providing L2 task seeds (default coding-agent).
  --data-dir <path>    Data directory (default from config).
  --config <path>      Config file.
  --cycles <n>         Improvement cycles to attempt (default 1; L1→L2 chain).
  --json               Machine-readable output.
  -h, --help           This help.

The L2 runner consumes L1 skill seeds (cross-layer handoff) and produces
export manifests (SFT/DPO JSONL) that later feed L3 distillation.`;

export async function cmdTrain(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['profile', 'data-dir', 'config', 'cycles', 'json', 'help'],
    valueFlags: ['profile', 'data-dir', 'config', 'cycles'],
    numberFlags: ['cycles'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(TRAIN_HELP);
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent, profile } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : 'coding-agent',
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
  });
  try {
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      bus: agent.bus,
      config: profile.improvement,
      runners: {
        l1: defaultL1Runner({ agent, gate: agent.gate }),
        l2: defaultL2Runner({ agent, gate: agent.gate, l2Tasks: profile.l2Tasks }),
        l3: defaultL3Runner({ agent, gate: agent.gate }),
        l4: defaultL4Runner({ agent, gate: agent.gate }),
      },
    });
    const cycles = typeof parsed.flags.cycles === 'number' ? parsed.flags.cycles : 1;
    const results = [];
    for (let i = 0; i < cycles; i++) {
      results.push(await controller.runCycle('l2'));
    }
    io.print({
      command: 'train',
      cycles: results.map((r) => ({
        cycle: r.cycle,
        accepted: r.accepted,
        artifacts: r.artifacts,
        tokensUsed: r.tokensUsed,
        gate: r.gate?.verdict,
        detail: r.detail,
      })),
      tokensConsumed: controller.tokensConsumed,
    });
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
