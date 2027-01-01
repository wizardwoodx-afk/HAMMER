/**
 * `rsirals evolve` — run L4 harness-evolution iterations (propose → approval
 * gate → apply → evaluate → regression gate → archive) on the agent's own
 * harness; the champion variant is adopted when it beats the incumbent.
 */
import { parseArgs } from '../../core/utils/args.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const EVOLVE_HELP = `rsirals evolve — evolve the agent's own harness (L4 DGM loop)

Usage:
  rsirals evolve [--profile coding-agent] [--iterations 3] [--proposals 2] [--json]

Options:
  --profile <id>        Agent profile providing benchmark seeds (default coding-agent).
  --data-dir <path>     Data directory (default from config).
  --config <path>       Config file.
  --iterations <n>      Evolution iterations (bounded by config budgets).
  --proposals <n>       Parallel patch proposals per iteration (DGM candidate pool).
  --no-adopt            Do not adopt the champion harness after the run.
  --json                Machine-readable output.
  -h, --help            This help.

Every iteration is gated: approval (HITL), frozen regression suites, and
archive insertion policy. Accepted variants are archived with lineage hashes.`;

export async function cmdEvolve(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['profile', 'data-dir', 'config', 'iterations', 'proposals', 'adopt', 'json', 'help'],
    valueFlags: ['profile', 'data-dir', 'config', 'iterations', 'proposals'],
    numberFlags: ['iterations', 'proposals'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(EVOLVE_HELP);
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent, profile } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : 'coding-agent',
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
    maxIterations: typeof parsed.flags.iterations === 'number' ? parsed.flags.iterations : undefined,
  });
  try {
    await agent.start();
    const summary = await agent.evolveHarness({
      proposalsPerIteration: typeof parsed.flags.proposals === 'number' ? parsed.flags.proposals : 1,
      adoptChampion: parsed.flags['no-adopt'] !== true,
    });
    io.print({
      command: 'evolve',
      championId: summary.championId,
      iterations: summary.iterations.map((i) => ({
        n: i.iteration,
        outcome: i.outcome,
        child: i.childVariantId,
        detail: i.detail,
      })),
      stoppedBecause: summary.stoppedBecause,
      adopted: summary.adopted,
      harnessVersion: summary.harnessVersion,
      profile: profile.id,
    });
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
