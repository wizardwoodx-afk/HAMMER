/**
 * Playbook: Home Walkthrough
 *
 * Playbook "home-walkthrough" — a monthly ten-minute home scan.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the home-walkthrough playbook. */
export const homeWalkthroughConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 43200,
  /** Max proposals per day. */
  maxPerDay: 1,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "walk each zone", guard: 'always', undo: 'none' },
    { index: 1, action: "log issues", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "create repair tickets", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface HomeWalkthroughStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface HomeWalkthroughRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly HomeWalkthroughStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * HomeWalkthroughRunner — executes the home-walkthrough playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class HomeWalkthroughRunner {
  readonly id = 'home-walkthrough';
  private readonly journal: HomeWalkthroughRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): HomeWalkthroughRunLog {
    this.runs++;
    const records: HomeWalkthroughStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of homeWalkthroughConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / homeWalkthroughConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1421,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: HomeWalkthroughRunLog = {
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
      id: 'home-walkthrough',
      title: "Home Walkthrough",
      description: "a monthly ten-minute home scan",
      triggerIds: ['midweek.cadence'],
      priority: homeWalkthroughConstants.priority,
      spoonCost: homeWalkthroughConstants.spoonCost,
      autoRunnable: homeWalkthroughConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: homeWalkthroughConstants.maxPerDay,
      cooldownMinutes: homeWalkthroughConstants.cooldownMinutes,
      preview: ["walk each zone", "log issues", "create repair tickets"],
    };
  }

  /** Journal, newest last. */
  history(): readonly HomeWalkthroughRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const homeWalkthroughPlaybook: Playbook = HomeWalkthroughRunner.definition();
