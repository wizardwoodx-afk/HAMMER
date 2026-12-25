/**
 * Playbook: Deliver the Morning Brief
 *
 * Playbook "morning-brief" — the day starts with a two-minute orientation.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the morning-brief playbook. */
export const morningBriefConstants = {
  /** Priority when fired. */
  priority: 2,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 60,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "read overnight captures", guard: 'always', undo: 'none' },
    { index: 1, action: "rank today tasks", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "deliver the brief", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface MorningBriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface MorningBriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly MorningBriefStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * MorningBriefRunner — executes the morning-brief playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class MorningBriefRunner {
  readonly id = 'morning-brief';
  private readonly journal: MorningBriefRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): MorningBriefRunLog {
    this.runs++;
    const records: MorningBriefStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of morningBriefConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / morningBriefConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1521,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: MorningBriefRunLog = {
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
      id: 'morning-brief',
      title: "Deliver the Morning Brief",
      description: "the day starts with a two-minute orientation",
      triggerIds: ['morning.brief.window'],
      priority: morningBriefConstants.priority,
      spoonCost: morningBriefConstants.spoonCost,
      autoRunnable: morningBriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: morningBriefConstants.maxPerDay,
      cooldownMinutes: morningBriefConstants.cooldownMinutes,
      preview: ["read overnight captures", "rank today tasks", "deliver the brief"],
    };
  }

  /** Journal, newest last. */
  history(): readonly MorningBriefRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const morningBriefPlaybook: Playbook = MorningBriefRunner.definition();
