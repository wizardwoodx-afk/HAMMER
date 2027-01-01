/**
 * Playbook: Prune the Backlog
 *
 * Playbook "backlog-prune" — backlogs get pruned weekly.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the backlog-prune playbook. */
export const backlogPruneConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 1440,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list stale tasks", guard: 'always', undo: 'none' },
    { index: 1, action: "prune aggressively", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "archive the rest", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface BacklogPruneStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface BacklogPruneRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly BacklogPruneStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * BacklogPruneRunner — executes the backlog-prune playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class BacklogPruneRunner {
  readonly id = 'backlog-prune';
  private readonly journal: BacklogPruneRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): BacklogPruneRunLog {
    this.runs++;
    const records: BacklogPruneStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of backlogPruneConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / backlogPruneConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1261,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: BacklogPruneRunLog = {
      playbook: this.id,
      startedAt: now,
      steps: records,
      succeeded,
      spoonsSpent: Math.round(spent * 100) / 100,
    };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  /** Execute one step deterministically; guards are simulated locally. */
  private executeStep(action: string): boolean {
    // Steps with side effects would route through the permission gate here.
    // The deterministic simulation always succeeds unless the action names
    // an external send, which requires approval by policy.
    if (action.includes('send') || action.includes('purchase')) {
      return false; // queued for approval instead of auto-run
    }
    return true;
  }

  /** The playbook definition (compatible with ProactiveEngine.registerPlaybook). */
  static definition(): Playbook {
    return {
      id: 'backlog-prune',
      title: "Prune the Backlog",
      description: "backlogs get pruned weekly",
      triggerIds: ['task.load.backlog'],
      priority: backlogPruneConstants.priority,
      spoonCost: backlogPruneConstants.spoonCost,
      autoRunnable: backlogPruneConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: backlogPruneConstants.maxPerDay,
      cooldownMinutes: backlogPruneConstants.cooldownMinutes,
      preview: ["list stale tasks", "prune aggressively", "archive the rest"],
    };
  }

  /** Journal, newest last. */
  history(): readonly BacklogPruneRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const backlogPrunePlaybook: Playbook = BacklogPruneRunner.definition();
