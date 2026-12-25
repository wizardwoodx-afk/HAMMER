// Team batch runner: executes a SubAgentTeam across a task set with bounded
// concurrency, per-task token scoping, progress events, and failure capture.

import { AbortedError, BudgetExceededError } from '../errors.js';
import { checkAbort, newId } from '../base.js';
import type { Task } from '../base.js';
import type { EventBus } from '../eventbus.js';
import { ScopedBudget } from '../budget.js';
import type { TokenSource } from '../budget.js';
import type { SubAgentTeam } from './sub-agent-team.js';
import type { TeamRolloutResult } from '../types.js';

export interface BatchRunOptions {
  readonly maxConcurrency?: number; // default 1 (deterministic)
  readonly scopeTokensPerTask?: number;
  readonly stopOnFirstFailure?: boolean;
  readonly batchId?: string;
}

export interface BatchRunResult {
  readonly batchId: string;
  readonly results: ReadonlyArray<{ readonly task: Task; readonly rollout?: TeamRolloutResult; readonly error?: string }>;
  readonly succeeded: number;
  readonly failed: number;
  readonly tokensSpent: number;
  readonly durationMs: number;
}

export class TeamBatchRunner {
  constructor(
    private readonly team: SubAgentTeam,
    private readonly budget: TokenSource,
    private readonly bus: EventBus,
  ) {}

  /** Run the team over tasks with optional bounded parallelism. */
  async run(tasks: readonly Task[], options: BatchRunOptions = {}, signal?: AbortSignal): Promise<BatchRunResult> {
    checkAbort(signal);
    const batchId = options.batchId ?? newId('batch');
    const startedAt = Date.now();
    const concurrency = Math.max(1, options.maxConcurrency ?? 1);
    const results: Array<BatchRunResult['results'][number]> = [];
    let succeeded = 0;
    let failed = 0;
    let tokensSpent = 0;

    const runOne = async (task: Task): Promise<BatchRunResult['results'][number]> => {
      checkAbort(signal);
      const scope = options.scopeTokensPerTask
        ? new ScopedBudget(this.budget, options.scopeTokensPerTask, `${batchId}:${task.id}`)
        : undefined;
      this.bus.emit('l3/team.rollout.start', {
        teamId: this.team.teamId, taskId: task.id, topology: this.team.currentTopology.kind,
      });
      try {
        const rollout = await this.team.run(
          { taskId: task.id, taskDescription: task.description, expected: task.expected, taskInput: task.input },
          signal,
        );
        if (scope) scope.charge(rollout.tokensSpent, 'rollout');
        else this.budget.charge(rollout.tokensSpent, `${batchId}:${task.id}`);
        return { task, rollout };
      } catch (err) {
        if (err instanceof AbortedError || (err instanceof Error && err.name === 'AbortError')) throw err;
        if (err instanceof BudgetExceededError) throw err;
        return { task, error: err instanceof Error ? err.message : String(err) };
      }
    };

    if (concurrency === 1) {
      for (const task of tasks) {
        const r = await runOne(task);
        results.push(r);
        if (r.rollout) {
          succeeded++;
          tokensSpent += r.rollout.tokensSpent;
        } else {
          failed++;
          if (options.stopOnFirstFailure) break;
        }
      }
    } else {
      const queue = [...tasks];
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length > 0) {
          checkAbort(signal);
          const task = queue.shift()!;
          const r = await runOne(task);
          results.push(r);
          if (r.rollout) {
            succeeded++;
            tokensSpent += r.rollout.tokensSpent;
          } else {
            failed++;
          }
        }
      });
      await Promise.all(workers);
    }

    this.bus.emit('l3/team.rollout.end', {
      teamId: this.team.teamId, taskId: batchId, tokens: tokensSpent, success: failed === 0,
    });
    return {
      batchId,
      results: results.sort((a, b) => a.task.id.localeCompare(b.task.id)),
      succeeded,
      failed,
      tokensSpent,
      durationMs: Date.now() - startedAt,
    };
  }
}
