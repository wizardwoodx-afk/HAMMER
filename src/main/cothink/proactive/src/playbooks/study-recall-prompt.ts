/**
 * Playbook: Study Recall Prompt
 *
 * Playbook "study-recall-prompt" — study streaks get active-recall prompts.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the study-recall-prompt playbook. */
export const studyRecallPromptConstants = {
  /** Priority when fired. */
  priority: 3,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: false,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "pick the material", guard: 'always', undo: 'none' },
    { index: 1, action: "prompt the recall", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "score it", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface StudyRecallPromptStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface StudyRecallPromptRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly StudyRecallPromptStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * StudyRecallPromptRunner — executes the study-recall-prompt playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class StudyRecallPromptRunner {
  readonly id = 'study-recall-prompt';
  private readonly journal: StudyRecallPromptRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): StudyRecallPromptRunLog {
    this.runs++;
    const records: StudyRecallPromptStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of studyRecallPromptConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / studyRecallPromptConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1479,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: StudyRecallPromptRunLog = {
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
      id: 'study-recall-prompt',
      title: "Study Recall Prompt",
      description: "study streaks get active-recall prompts",
      triggerIds: ['energy.peak.window'],
      priority: studyRecallPromptConstants.priority,
      spoonCost: studyRecallPromptConstants.spoonCost,
      autoRunnable: studyRecallPromptConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: studyRecallPromptConstants.maxPerDay,
      cooldownMinutes: studyRecallPromptConstants.cooldownMinutes,
      preview: ["pick the material", "prompt the recall", "score it"],
    };
  }

  /** Journal, newest last. */
  history(): readonly StudyRecallPromptRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const studyRecallPromptPlaybook: Playbook = StudyRecallPromptRunner.definition();
