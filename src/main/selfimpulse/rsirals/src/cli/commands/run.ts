/**
 * `rsirals run` — run one task through the agent loop, or start a queue
 * session reading tasks from a JSONL file. Rich help, --json output mode.
 */
import { parseArgs } from '../../core/utils/args.js';
import { RsiralsAgent, type AgentTaskInput } from '../../agent/index.js';
import { createAgentForCli, buildRunController, loadCliConfig, buildExplainability } from '../bootstrap.js';
import { usageError, toCliError, EXIT_OK } from '../errors.js';
import { makeIo } from '../io.js';
import { promises as fs } from 'node:fs';

export const RUN_HELP = `rsirals run — execute tasks through the RSIRALS agent loop

Usage:
  rsirals run --task "do the thing" [--task-type code-gen] [--profile coding-agent]
  rsirals run --tasks-file tasks.jsonl [--profile research-agent] [--concurrency 2]

Options:
  --task <text>          One natural-language task to run.
  --task-type <tag>      Task type tag for L1 retrieval (default: generic).
  --tasks-file <path>    JSONL file of tasks {taskType, input, expected?}.
  --profile <id>         Agent profile: research-agent | coding-agent | ops-agent.
  --data-dir <path>      Data directory (default from config).
  --config <path>        Config file (default: search ./rsirals.config.json).
  --checkpoint <path>    Queue checkpoint for session resumability.
  --concurrency <n>      Max concurrent tasks (default 1).
  --explain              Append a provenance trace for the last episode.
  --json                 Machine-readable output.
  -h, --help             This help.

Exit codes: 0 ok, 1 runtime error, 2 usage error.`;

/** Entry for `rsirals run`. Returns process exit code. */
export async function cmdRun(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['task', 'task-type', 'tasks-file', 'profile', 'data-dir', 'config', 'checkpoint', 'concurrency', 'explain', 'json', 'help'],
    valueFlags: ['task', 'task-type', 'tasks-file', 'profile', 'data-dir', 'config', 'checkpoint', 'concurrency'],
    numberFlags: ['concurrency'],
    aliases: { h: 'help', t: 'task' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(RUN_HELP);
    return EXIT_OK;
  }
  const taskText = typeof parsed.flags.task === 'string' ? parsed.flags.task : undefined;
  const tasksFile = typeof parsed.flags.tasksFile === 'string' ? parsed.flags.tasksFile : undefined;
  if (!taskText && !tasksFile) {
    throw usageError('rsirals run requires --task or --tasks-file (see --help)');
  }
  const loaded = loadCliConfig(typeof parsed.flags.config === 'string' ? parsed.flags.config : undefined);
  const { agent } = await createAgentForCli(loaded, {
    profileId: typeof parsed.flags.profile === 'string' ? parsed.flags.profile : undefined,
    dataDir: typeof parsed.flags.dataDir === 'string' ? parsed.flags.dataDir : undefined,
  });
  try {
    await agent.start();

    if (taskText) {
      const result = await agent.runTask({
        taskType: typeof parsed.flags.taskType === 'string' ? parsed.flags.taskType : 'generic',
        input: taskText,
      });
      io.print(jsonView(result));
      if (parsed.flags.explain === true) {
        const explain = buildExplainability(agent);
        io.print({ explain: await explain.explainReward(result.episodeId) });
      }
      return EXIT_OK;
    }

    // Queue session from a JSONL tasks file.
    const text = await fs.readFile(tasksFile!, 'utf8');
    const tasks: AgentTaskInput[] = text.split('\n').filter((l) => l.trim()).map((line, i) => {
      const rec = JSON.parse(line) as Partial<AgentTaskInput>;
      if (!rec.input) throw usageError(`tasks-file line ${i + 1} missing 'input'`);
      return { taskType: rec.taskType ?? 'generic', input: rec.input, expected: rec.expected, taskId: rec.taskId };
    });
    const controller = buildRunController(
      agent,
      typeof parsed.flags.checkpoint === 'string' ? parsed.flags.checkpoint : undefined,
      typeof parsed.flags.concurrency === 'number' ? parsed.flags.concurrency : 1,
    );
    for (const t of tasks) controller.enqueue(t);
    const totals = await controller.drain();
    io.print({ session: 'completed', ...totals, tasks: controller.listTasks().map(queueView) });
    await controller.stop();
    return EXIT_OK;
  } finally {
    await agent.shutdown();
  }
}

/** Shape a task result for output (both modes). */
export function jsonView(result: Awaited<ReturnType<RsiralsAgent['runTask']>>): Record<string, unknown> {
  return {
    taskId: result.taskId,
    episodeId: result.episodeId,
    outcome: result.outcome,
    answer: result.answer,
    toolCalls: result.toolCalls,
    skillsUsed: result.skillsUsed,
    l1: result.l1,
    tokens: { in: result.tokensIn, out: result.tokensOut },
    durationMs: result.durationMs,
  };
}

export function queueView(t: { taskId: string; state: string; priority: number; error?: string }): Record<string, unknown> {
  return { taskId: t.taskId, state: t.state, priority: t.priority, error: t.error };
}

/** Exported for tests: run with an injected agent (offline). */
export async function runWithAgent(agent: RsiralsAgent, args: { task: string; taskType?: string }): Promise<Awaited<ReturnType<RsiralsAgent['runTask']>>> {
  try {
    await agent.start();
    return await agent.runTask({ taskType: args.taskType ?? 'generic', input: args.task });
  } finally {
    await agent.shutdown();
  }
}

/** Guard used by main() to surface typed CLI errors uniformly. */
export function rethrow(err: unknown): never {
  throw toCliError(err);
}
