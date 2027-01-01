/**
 * `rsirals skills` — inspect the L1 skill library: list, search, stats.
 */
import { parseArgs } from '../../core/utils/args.js';
import { createAgentForCli, loadCliConfig } from '../bootstrap.js';
import { usageError, EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';

export const SKILLS_HELP = `rsirals skills — inspect the skill library (L1)

Usage:
  rsirals skills list [--status draft|active|deprecated] [--limit 20] [--json]
  rsirals skills search <query> [--limit 5] [--json]
  rsirals skills stats [--json]
  rsirals skills show <skill-id> [--json]

Subcommands:
  list    List skills (id, name, status, version, success rate).
  search  Hybrid (embedding + BM25) retrieval against a query.
  stats   Library totals: counts by status, top skills by usage.
  show    Full record for one skill.

Options: --profile, --data-dir, --config, --json, -h/--help.`;

interface SkillView {
  id: string;
  name: string;
  status: string;
  version: number;
  taskType?: string;
  successRate: number;
  applications: number;
  retrievals: number;
}

export async function cmdSkills(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const parsed = parseArgs(rest, {
    known: ['status', 'limit', 'profile', 'data-dir', 'config', 'json', 'help'],
    valueFlags: ['status', 'limit', 'profile', 'data-dir', 'config'],
    numberFlags: ['limit'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help || !sub) {
    io.write(SKILLS_HELP);
    if (!sub) throw usageError('rsirals skills requires a subcommand: list | search | stats | show');
    return EXIT_OK;
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : undefined,
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
  });
  try {
    await agent.start();
    const signal = undefined;
    const limit = typeof parsed.flags.limit === 'number' ? parsed.flags.limit : 20;
    if (sub === 'list') {
      const all = await agent.l1.registry.list(signal);
      const statusFilter = typeof parsed.flags.status === 'string' ? parsed.flags.status : undefined;
      const views = all
        .filter((e) => !statusFilter || e.status === statusFilter)
        .slice(0, limit)
        .map(toView);
      io.print({ command: 'skills list', count: views.length, skills: views });
      return EXIT_OK;
    }
    if (sub === 'search') {
      const query = parsed.positionals[0];
      if (!query) throw usageError('rsirals skills search requires a query');
      const matches = await agent.l1.retriever.retrieve(
        { text: query, limit, includeDeprecated: false, includeMeta: false, minSuccessRate: 0 },
        signal,
      );
      io.print({
        command: 'skills search',
        query,
        matches: matches.map((m) => ({ skillId: m.skillId, score: Number(m.score.toFixed(3)), version: m.version })),
      });
      return EXIT_OK;
    }
    if (sub === 'stats') {
      const all = await agent.l1.registry.list(signal);
      const byStatus: Record<string, number> = {};
      for (const e of all) byStatus[e.status] = (byStatus[e.status] ?? 0) + 1;
      const top = [...all]
        .sort((a, b) => b.usage.applications - a.usage.applications)
        .slice(0, 5)
        .map(toView);
      io.print({ command: 'skills stats', total: all.length, byStatus, topByUsage: top });
      return EXIT_OK;
    }
    if (sub === 'show') {
      const id = parsed.positionals[0];
      if (!id) throw usageError('rsirals skills show requires a skill id');
      const entry = await agent.l1.registry.find(id, signal);
      if (!entry) {
        io.print({ command: 'skills show', found: false, id });
        return EXIT_OK;
      }
      io.print({
        command: 'skills show',
        found: true,
        skill: { ...toView(entry), trigger: entry.metadata.trigger, versions: entry.versions.map((v) => ({ version: v.version, changelog: v.changelog, evidenceEpisodes: v.evidenceEpisodes })) },
      });
      return EXIT_OK;
    }
    throw usageError(`unknown subcommand '${sub}' (see rsirals skills --help)`);
  } finally {
    await agent.shutdown();
  }
}

function toView(e: { id: string; metadata: { name: string; taskType?: string }; status: string; version: number; usage: { applications: number; retrievals: number; recentSuccessRate: number } }): SkillView {
  return {
    id: e.id,
    name: e.metadata.name,
    status: e.status,
    version: e.version,
    taskType: e.metadata.taskType,
    successRate: Number(e.usage.recentSuccessRate.toFixed(3)),
    applications: e.usage.applications,
    retrievals: e.usage.retrievals,
  };
}
