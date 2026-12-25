/**
 * Playbook: Presentation Close Debrief
 *
 * Playbook "presentation-close-debrief" — runs a structured decompression sequence after a high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the presentation-close-debrief playbook. */
export const presentationCloseDebriefConstants = {
  priority: 5,
  spoonCost: 1.73,
  cooldownMinutes: 157,
  maxPerDay: 3,
  autoRunnable: false,
} as const;

/** One executed step record. */
export interface PresentationCloseDebriefStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PresentationCloseDebriefRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PresentationCloseDebriefStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PresentationCloseDebriefRunner — runs a structured decompression sequence after a high-stakes moment
 */
export class PresentationCloseDebriefRunner {
  readonly id = 'presentation-close-debrief';
  private readonly journal: PresentationCloseDebriefRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PresentationCloseDebriefRunLog {
    this.runs++;
    const records: PresentationCloseDebriefStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1888, ok });
      succeeded = succeeded && ok;
    }
    const log: PresentationCloseDebriefRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'presentation-close-debrief',
      title: "Presentation Close Debrief",
      description: "runs a structured decompression sequence after a high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: presentationCloseDebriefConstants.priority,
      spoonCost: presentationCloseDebriefConstants.spoonCost,
      autoRunnable: presentationCloseDebriefConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: presentationCloseDebriefConstants.maxPerDay,
      cooldownMinutes: presentationCloseDebriefConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PresentationCloseDebriefRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const presentationCloseDebriefPlaybook: Playbook = PresentationCloseDebriefRunner.definition();
