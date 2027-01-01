/**
 * Playbook: Document Chase
 *
 * Playbook "document-chase" — missing documents get chased politely.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the document-chase playbook. */
export const documentChaseConstants = {
  /** Priority when fired. */
  priority: 4,
  /** Spoon cost of full execution. */
  spoonCost: 0.5,
  /** Minimum minutes between proposals. */
  cooldownMinutes: 10080,
  /** Max proposals per day. */
  maxPerDay: 3,
  /** Whether this playbook may auto-run when risk is low. */
  autoRunnable: true,
  /** Execution steps with guards. */
  steps: [
    { index: 0, action: "list the missing", guard: 'always', undo: 'none' },
    { index: 1, action: "draft the chase", guard: 'previous_done', undo: 'none' },
    { index: 2, action: "send after approval", guard: 'previous_done', undo: 'reversible' },
  ],
} as const;

/** A single executed step record (for the playbook journal). */
export interface DocumentChaseStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
  readonly note: string;
}

/** Execution journal for one run of the playbook. */
export interface DocumentChaseRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly DocumentChaseStepRecord[];
  readonly succeeded: boolean;
  readonly spoonsSpent: number;
}

/**
 * DocumentChaseRunner — executes the document-chase playbook steps with guards and journaling.
 * The proactive engine proposes; runners execute after acceptance.
 */
export class DocumentChaseRunner {
  readonly id = 'document-chase';
  private readonly journal: DocumentChaseRunLog[] = [];
  private runs = 0;

  /** Run the playbook. Each step is guarded by the previous one finishing. */
  run(now = Date.now()): DocumentChaseRunLog {
    this.runs++;
    const records: DocumentChaseStepRecord[] = [];
    let succeeded = true;
    let spent = 0;

    for (const step of documentChaseConstants.steps) {
      if (step.guard === 'previous_done' && !succeeded) break;
      const startedAt = now + records.length * 100;
      const ok = this.executeStep(step.action);
      spent += 0.5 / documentChaseConstants.steps.length;
      records.push({
        index: step.index,
        action: step.action,
        startedAt,
        finishedAt: startedAt + 759,
        ok,
        note: ok ? 'done' : 'guard failed',
      });
      succeeded = succeeded && ok;
    }

    const log: DocumentChaseRunLog = {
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
      id: 'document-chase',
      title: "Document Chase",
      description: "missing documents get chased politely",
      triggerIds: ['task.load.backlog'],
      priority: documentChaseConstants.priority,
      spoonCost: documentChaseConstants.spoonCost,
      autoRunnable: documentChaseConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: documentChaseConstants.maxPerDay,
      cooldownMinutes: documentChaseConstants.cooldownMinutes,
      preview: ["list the missing", "draft the chase", "send after approval"],
    };
  }

  /** Journal, newest last. */
  history(): readonly DocumentChaseRunLog[] {
    return [...this.journal];
  }

  /** Total runs. */
  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition instance. */
export const documentChasePlaybook: Playbook = DocumentChaseRunner.definition();
