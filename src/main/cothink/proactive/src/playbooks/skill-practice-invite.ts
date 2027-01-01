/**
 * Playbook: Skill Practice Invite
 *
 * Playbook "skill-practice-invite" — skills in the tree get practice invites.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the skill-practice-invite playbook. */
export const skillPracticeInviteConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 720,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "find the due skill", guard: 'always', undo: 'none' },
    { index: 1, action: "invite the practice", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface SkillPracticeInviteStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface SkillPracticeInviteRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly SkillPracticeInviteStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * SkillPracticeInviteRunner — executes the skill-practice-invite playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class SkillPracticeInviteRunner {
  readonly id = 'skill-practice-invite';
  private readonly journal: SkillPracticeInviteRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): SkillPracticeInviteRunLog {
    this.runs++;
    const records: SkillPracticeInviteStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of skillPracticeInviteConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / skillPracticeInviteConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 1796,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: SkillPracticeInviteRunLog = {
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
      id: 'skill-practice-invite',
      title: "Skill Practice Invite",
      description: "skills in the tree get practice invites",
      triggerIds: ['energy.peak.window'],
      priority: skillPracticeInviteConstants.priority,
      spoonCost: skillPracticeInviteConstants.spoonCost,
      autoRunnable: skillPracticeInviteConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: skillPracticeInviteConstants.maxPerDay,
      cooldownMinutes: skillPracticeInviteConstants.cooldownMinutes,
      preview: ["find the due skill", "invite the practice"],
    };
  }

  /** Journal, newest last. */
  history(): readonly SkillPracticeInviteRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const skillPracticeInvitePlaybook: Playbook = SkillPracticeInviteRunner.definition();
