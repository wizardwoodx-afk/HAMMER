/**
 * `rsirals distill` — run L3 distillation rounds: curate recent agent
 * trajectories, distill winners (MASS/SAGE skill-KD) back into the library.
 */
import { parseArgs } from '../../core/utils/args.js';
import { RecursiveImprovementController, defaultL3Runner } from '../../agent/index.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const DISTILL_HELP = `rsirals distill — L3 trajectory curation + distillation rounds

Usage:
  rsirals distill [--profile research-agent] [--rounds 1] [--data-dir ./data] [--json]

Options:
  --profile <id>      Agent profile (default research-agent).
  --data-dir <path>   Data directory (default from config).
  --config <path>     Config file.
  --rounds <n>        Distillation rounds to run (default 1).
  --json              Machine-readable output.
  -h, --help          This help.

Winners are curated from the recent episode corpus; rejected trajectories are
reported with their filter verdicts for the audit trail.`;

export async function cmdDistill(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['profile', 'data-dir', 'config', 'rounds', 'json', 'help'],
    valueFlags: ['profile', 'data-dir', 'config', 'rounds'],
    numberFlags: ['rounds'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DISTILL_HELP);
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent, profile } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : 'research-agent',
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
  });
  try {
    await agent.start();
    const controller = new RecursiveImprovementController({
      agent,
      gate: agent.gate,
      bus: agent.bus,
      config: profile.improvement,
      runners: { l3: defaultL3Runner({ agent, gate: agent.gate, l3Tasks: [] }) },
    });
    const rounds = typeof parsed.flags.rounds === 'number' ? parsed.flags.rounds : 1;
    const results = [];
    for (let i = 0; i < rounds; i++) {
      results.push(await controller.runCycle('l3'));
    }
    io.print({
      command: 'distill',
      rounds: results.map((r) => ({
        cycle: r.cycle,
        accepted: r.accepted,
        winners: r.artifacts.length,
        gate: r.gate?.verdict,
        detail: r.detail,
      })),
    });
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
