/**
 * `rsirals improve` — run explicit recursive improvement cycles (the
 * survey arXiv:2607.13104 what/when/how policy): either an autonomous run
 * until the controller goes idle, or a specific layer. Every cycle routes
 * through the safety gate; the report includes per-cycle provenance.
 */
import { parseArgs } from '../../core/utils/args.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import {
  RecursiveImprovementController,
  defaultL1Runner,
  defaultL2Runner,
  defaultL3Runner,
  defaultL4Runner,
  ExplainabilityEngine,
  type LayerKind,
} from '../../agent/index.js';
import { usageError, EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const IMPROVE_HELP = `rsirals improve — run recursive improvement cycles

Usage:
  rsirals improve auto [--max-cycles 8] [--data-dir ./data] [--json]
  rsirals improve <layer> [--data-dir ./data] [--json]     (l1 | l2 | l3 | l4)

Cross-layer handoffs: L1 skills feed L2 rollouts; L2/L3 exports feed policy
updates; L4 patches are gated + archived. Budgets and backpressure are
enforced by the controller.`;

const LAYERS: readonly LayerKind[] = ['l1', 'l2', 'l3', 'l4'];

export async function cmdImprove(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['data-dir', 'profile', 'config', 'max-cycles', 'json', 'help'],
    valueFlags: ['data-dir', 'profile', 'config', 'max-cycles'],
    numberFlags: ['max-cycles'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  const [mode] = parsed.positionals;
  if (parsed.flags.help || !mode) {
    io.write(IMPROVE_HELP);
    if (!parsed.flags.help && !mode) throw usageError('rsirals improve requires a mode: auto | l1 | l2 | l3 | l4');
    return EXIT_OK;
  }
  if (mode !== 'auto' && !LAYERS.includes(mode as LayerKind)) {
    throw usageError(`unknown improve mode '${mode}' (known: auto, ${LAYERS.join(', ')})`);
  }
  const profileId = typeof parsed.flags.profile === 'string' ? parsed.flags.profile : undefined;
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const dataDir = typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : loaded.config.store.dataDir;
  const maxCycles = typeof parsed.flags.maxCycles === 'string' || typeof parsed.flags.maxCycles === 'number'
    ? Number(parsed.flags.maxCycles)
    : undefined;
  const { agent } = await createAgentForCli(loaded, { dataDir, offline: true, profileId });
  try {
    await agent.start();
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
    const cycles = mode === 'auto'
      ? await controller.runAuto({ maxCycles: maxCycles ?? controller.config.maxCyclesPerRun })
      : [await controller.runCycle(mode as LayerKind)];
    const explain = new ExplainabilityEngine({
      l1: agent.l1,
      auditLog: agent.auditLog,
      archive: agent.evolution?.archive,
    });
    const provenance = [];
    for (const cycle of cycles) {
      provenance.push((await explain.explainCycle(cycle)).citations);
    }
    io.print({
      command: 'improve',
      mode,
      cyclesExecuted: cycles.length,
      tokensConsumed: controller.tokensConsumed,
      cycles: cycles.map((c) => ({
        cycle: c.cycle,
        layer: c.layer,
        accepted: c.accepted,
        tokensUsed: c.tokensUsed,
        gate: c.gate ? { verdict: c.gate.verdict, stage: c.gate.stage } : null,
        artifacts: c.artifacts,
        detail: c.detail,
      })),
      provenance,
    });
    // Auto mode going idle (zero cycles) is healthy; single-layer requests
    // always succeed when the cycle executed (gate verdict is in the report).
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
