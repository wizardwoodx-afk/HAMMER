/**
 * Playbook: Organize the Day Captures
 *
 * Playbook "capture-organize" — quick captures get organized in the evening.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the capture-organize playbook. */
export const captureOrganizeConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.75,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list unorganized captures", guard: 'always', undo: 'none' },
    { index: 1, action: "tag and link", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "extract facts", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface CaptureOrganizeStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface CaptureOrganizeRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly CaptureOrganizeStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * CaptureOrganizeRunner — executes the capture-organize playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class CaptureOrganizeRunner {
  readonly id = 'capture-organize';
  private readonly journal: CaptureOrganizeRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): CaptureOrganizeRunLog {
    this.runs++;
    const records: CaptureOrganizeStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of captureOrganizeConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.75 / captureOrganizeConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1960,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: CaptureOrganizeRunLog = {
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
      id: 'capture-organize',
      title: "Organize the Day Captures",
      description: "quick captures get organized in the evening",
      triggerIds: ['evening.review.window'],
      priority: captureOrganizeConstants.priority,
      spoonCost: captureOrganizeConstants.spoonCost,
      autoRunnable: captureOrganizeConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: captureOrganizeConstants.maxPerDay,
      cooldownMinutes: captureOrganizeConstants.cooldownMinutes,
      preview: ["list unorganized captures", "tag and link", "extract facts"],
    };
  }

  /** Journal, newest last. */
  history(): readonly CaptureOrganizeRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const captureOrganizePlaybook: Playbook = CaptureOrganizeRunner.definition();
