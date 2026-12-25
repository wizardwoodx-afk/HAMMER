/**
 * Playbook: Language Drill Invite
 *
 * Playbook "language-drill-invite" — language streaks get their drill.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the language-drill-invite playbook. */
export const languageDrillInviteConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 2,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "load the due deck", guard: 'always', undo: 'none' },
    { index: 1, action: "invite the drill", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface LanguageDrillInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface LanguageDrillInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly LanguageDrillInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * LanguageDrillInviteRunner — executes the language-drill-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class LanguageDrillInviteRunner {
  readonly id = 'language-drill-invite';
  private readonly journal: LanguageDrillInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): LanguageDrillInviteRunLog {
    this.runs++;
    const records: LanguageDrillInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of languageDrillInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / languageDrillInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 637,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: LanguageDrillInviteRunLog = {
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
      id: 'language-drill-invite',
      title: "Language Drill Invite",
      description: "language streaks get their drill",
      triggerIds: ['morning.brief.window'],
      priority: languageDrillInviteConstants.priority,
      spoonCost: languageDrillInviteConstants.spoonCost,
      autoRunnable: languageDrillInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: languageDrillInviteConstants.maxPerDay,
      cooldownMinutes: languageDrillInviteConstants.cooldownMinutes,
      preview: ["load the due deck", "invite the drill"],
    };
  }

  /** Journal, newest last. */
  history(): readonly LanguageDrillInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const languageDrillInvitePlaybook: Playbook = LanguageDrillInviteRunner.definition();
