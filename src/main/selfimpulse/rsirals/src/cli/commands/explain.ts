/**
 * `rsirals explain` — full explainability over the agent's decisions: skill
 * provenance, reward derivation for an episode, variant lineage, or the most
 * recent episode. Read-only; every report is a citation chain over L1/L4
 * stores and the hash-chained audit log.
 */
import { parseArgs } from '../../core/utils/args.js';
import { createAgentForCli, buildExplainability, loadCliConfig } from '../bootstrap.js';
import { ExplainabilityEngine } from '../../agent/explain.js';
import { usageError, EXIT_OK, EXIT_RUNTIME } from '../errors.js';
import { makeIo } from '../io.js';

export const EXPLAIN_HELP = `rsirals explain — provenance traces for agent decisions

Usage:
  rsirals explain skill <skill-id> [--data-dir ./data] [--json]
  rsirals explain episode <episode-id> [--data-dir ./data] [--json]
  rsirals explain variant <variant-id> [--data-dir ./data] [--json]
  rsirals explain latest [--data-dir ./data] [--json]   (most recent episode)

Reports cite episodes, skill versions, verifier verdicts, gate decisions and
approvals. Exit 1 when the subject cannot be found.`;

export async function cmdExplain(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['data-dir', 'config', 'json', 'help'],
    valueFlags: ['data-dir', 'config'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help || parsed.positionals.length === 0) {
    io.write(EXPLAIN_HELP);
    if (!parsed.flags.help && parsed.positionals.length === 0) {
      throw usageError('rsirals explain requires a kind: skill | episode | variant | latest');
    }
    return EXIT_OK;
  }
  const [kind, ...rest] = parsed.positionals;
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const dataDir = typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : loaded.config.store.dataDir;
  const { agent } = await createAgentForCli(loaded, { dataDir, offline: true });
  try {
    await agent.start();
    const engine: ExplainabilityEngine = buildExplainability(agent);
    let report;
    switch (kind) {
      case 'skill': {
        const id = rest[0];
        if (!id) throw usageError('rsirals explain skill <skill-id>');
        report = await engine.explainSkill(id);
        break;
      }
      case 'episode': {
        const id = rest[0];
        if (!id) throw usageError('rsirals explain episode <episode-id>');
        report = await engine.explainReward(id);
        break;
      }
      case 'variant': {
        const id = rest[0];
        if (!id) throw usageError('rsirals explain variant <variant-id>');
        report = await engine.explainVariant(id);
        break;
      }
      case 'latest': {
        const { explainLatestEpisode } = await import('../../agent/explain.js');
        report = await explainLatestEpisode(engine);
        if (!report) {
          io.print({ command: 'explain', found: false, detail: 'no episodes recorded yet' });
          return EXIT_RUNTIME;
        }
        break;
      }
      default:
        throw usageError(`unknown explain kind '${kind}' (known: skill | episode | variant | latest)`);
    }
    const notFound = report.summary.includes('not found');
    io.print({
      command: 'explain',
      kind: report.decisionKind,
      subjectId: report.subjectId,
      found: !notFound,
      summary: report.summary,
      chain: report.chain.map((c) => ({ kind: c.kind, ref: c.ref, detail: c.detail })),
      citations: report.citations,
      generatedAt: report.generatedAt,
    });
    return notFound ? EXIT_RUNTIME : EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}
