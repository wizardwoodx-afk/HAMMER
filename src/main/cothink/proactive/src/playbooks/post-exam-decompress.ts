/**
 * Playbook: Post Exam Decompress
 *
 * Playbook "post-exam-decompress" — runs a focused preparation sequence before a predictable high-stakes moment.
 *
 */

import type { Playbook } from '../proactive-engine';

/** Tuning constants for the post-exam-decompress playbook. */
export const postExamDecompressConstants = {
  priority: 1,
  spoonCost: 0.68,
  cooldownMinutes: 1402,
  maxPerDay: 1,
  autoRunnable: true,
} as const;

/** One executed step record. */
export interface PostExamDecompressStepRecord {
  readonly index: number;
  readonly action: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly ok: boolean;
}

/** Execution journal for one run. */
export interface PostExamDecompressRunLog {
  readonly playbook: string;
  readonly startedAt: number;
  readonly steps: readonly PostExamDecompressStepRecord[];
  readonly succeeded: boolean;
}

/**
 * PostExamDecompressRunner — runs a focused preparation sequence before a predictable high-stakes moment
 */
export class PostExamDecompressRunner {
  readonly id = 'post-exam-decompress';
  private readonly journal: PostExamDecompressRunLog[] = [];
  private runs = 0;

  run(now = Date.now()): PostExamDecompressRunLog {
    this.runs++;
    const records: PostExamDecompressStepRecord[] = [];
    let succeeded = true;
    const actions = ['assess the situation', 'prepare the artifacts', 'execute the sequence', 'verify and close'];
    for (let i = 0; i < actions.length; i++) {
      const startedAt = now + i * 100;
      const ok = !actions[i].includes('send');
      records.push({ index: i, action: actions[i], startedAt, finishedAt: startedAt + 1924, ok });
      succeeded = succeeded && ok;
    }
    const log: PostExamDecompressRunLog = { playbook: this.id, startedAt: now, steps: records, succeeded };
    this.journal.push(log);
    if (this.journal.length > 50) this.journal.shift();
    return log;
  }

  static definition(): Playbook {
    return {
      id: 'post-exam-decompress',
      title: "Post Exam Decompress",
      description: "runs a focused preparation sequence before a predictable high-stakes moment",
      triggerIds: ['midweek.cadence', 'evening.review.window'],
      priority: postExamDecompressConstants.priority,
      spoonCost: postExamDecompressConstants.spoonCost,
      autoRunnable: postExamDecompressConstants.autoRunnable,
      respectsQuietHours: true,
      maxPerDay: postExamDecompressConstants.maxPerDay,
      cooldownMinutes: postExamDecompressConstants.cooldownMinutes,
      preview: ["assess the situation", "prepare the artifacts", "execute the sequence", "verify and close"],
    };
  }

  history(): readonly PostExamDecompressRunLog[] {
    return [...this.journal];
  }

  get runCount(): number {
    return this.runs;
  }
}

/** The assembled playbook definition. */
export const postExamDecompressPlaybook: Playbook = PostExamDecompressRunner.definition();
