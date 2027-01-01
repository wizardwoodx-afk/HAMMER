// Concurrent genome evaluator (MASS search throughput): evaluates genomes on
// task batches with bounded concurrency, per-genome abort, and deterministic
// result ordering regardless of completion order.

import { checkAbort } from '../base.js';
import type { Task } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { ModelClient } from '../ports.js';
import type { ScoredGenome, SearchConfig, TeamMessageBudget, WorkflowGenome } from '../types.js';
import { SubAgentTeam, defaultJudge } from '../teams/sub-agent-team.js';
import { evaluateGenome } from './evaluate.js';
import { genomeSignature } from './genome.js';

export interface ConcurrentEvaluationOptions {
  readonly config: SearchConfig;
  readonly budget: TeamMessageBudget;
  readonly baselineTokensPerTask: number;
  readonly concurrency: number; // max genomes evaluated simultaneously
}

export interface ConcurrentEvaluationResult {
  readonly scored: readonly ScoredGenome[];
  readonly failures: readonly { genomeId: string; error: string }[];
}

/**
 * Evaluate many genomes with a concurrency cap. Each genome gets its own
 * SubAgentTeam; tasks within a genome run sequentially (team state is
 * per-rollout), but genomes are independent so they parallelize cleanly.
 */
export async function evaluateGenomesConcurrently(
  model: ModelClient,
  bus: EventBus,
  genomes: readonly WorkflowGenome[],
  tasks: readonly Task[],
  options: ConcurrentEvaluationOptions,
  signal?: AbortSignal,
): Promise<ConcurrentEvaluationResult> {
  const concurrency = Math.max(1, options.concurrency);
  const scored: ScoredGenome[] = [];
  const failures: Array<{ genomeId: string; error: string }> = [];

  let cursor = 0;
  const worker = async () => {
    while (cursor < genomes.length) {
      checkAbort(signal);
      const genome = genomes[cursor++]!;
      try {
        scored.push(await evaluateOne(model, bus, genome, tasks, options, signal));
      } catch (err) {
        if (signal?.aborted) return;
        failures.push({
          genomeId: genome.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, genomes.length) }, () => worker()));
  // deterministic output ordering: sort by genome id
  scored.sort((a, b) => a.genome.id.localeCompare(b.genome.id));
  return { scored, failures };
}

async function evaluateOne(
  model: ModelClient,
  bus: EventBus,
  genome: WorkflowGenome,
  tasks: readonly Task[],
  options: ConcurrentEvaluationOptions,
  signal?: AbortSignal,
): Promise<ScoredGenome> {
  const team = new SubAgentTeam(
    {
      kind: genome.topology,
      roles: genome.roles,
      edges: genome.edges,
      answerRoles: genome.answerRoles,
    },
    model,
    bus,
    { budget: options.budget },
    defaultJudge,
  );
  const scores: number[] = [];
  let tokens = 0;
  for (const task of tasks) {
    checkAbort(signal);
    const rollout = await team.run({ taskId: task.id, taskDescription: task.description, expected: task.expected }, signal);
    scores.push(rollout.outcome.score);
    tokens += rollout.tokensSpent;
  }
  const tokensPerTask = tasks.length > 0 ? tokens / tasks.length : 0;
  const { evaluation, fitness } = evaluateGenome({
    genome,
    taskScores: scores,
    tokensPerTask,
    baselineTokensPerTask: options.baselineTokensPerTask,
  });
  void genomeSignature(genome); // signature available for downstream caching
  return { genome, evaluation, fitness };
}

/**
 * Cache for genome evaluations keyed by (genome signature, task batch hash).
 * Prevents re-paying rollout cost for unchanged genomes across generations.
 */
export class EvaluationCache {
  private readonly entries = new Map<string, ScoredGenome>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly taskBatchHash: string) {}

  key(genome: WorkflowGenome): string {
    return `${this.taskBatchHash}|${genomeSignature(genome)}`;
  }

  get(genome: WorkflowGenome): ScoredGenome | undefined {
    const v = this.entries.get(this.key(genome));
    if (v) this.hits++;
    else this.misses++;
    return v;
  }

  set(genome: WorkflowGenome, scored: ScoredGenome): void {
    this.entries.set(this.key(genome), scored);
  }

  stats(): { size: number; hits: number; misses: number; hitRate: number } {
    const total = this.hits + this.misses;
    return {
      size: this.entries.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }
}

/** Stable hash of a task batch (ids only — content changes invalidate). */
export function taskBatchHash(tasks: readonly Task[]): string {
  const ids = tasks.map((t) => t.id).sort().join(',');
  let h = 5381;
  for (let i = 0; i < ids.length; i++) h = (Math.imul(h, 33) ^ ids.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
