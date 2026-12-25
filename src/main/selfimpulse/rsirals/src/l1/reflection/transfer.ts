/**
 * Cross-task-type lesson transfer (reflection taxonomy, arXiv:2607.13104):
 * decides which lessons generalize beyond their source task type. General
 * (type-agnostic) lessons are promoted to global scope; type-specific lessons
 * that are attempted in a foreign task type and fail there are re-scoped,
 * preventing negative transfer. Pure decision logic over memory + episodes.
 */
import type { MemoryItem } from '../schemas/memory.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import { clamp, tokenize } from '../utils.js';

export interface TransferOptions {
  /** Token overlap above which a lesson counts as relevant to a foreign episode. */
  relevanceThreshold?: number;
  /** Foreign-type failures before a lesson is re-scoped to its origin type. */
  maxForeignFailures?: number;
  /** Successes in foreign types before a lesson is promoted to global scope. */
  foreignSuccessesForGeneralization?: number;
}

const DEFAULTS: Required<TransferOptions> = {
  relevanceThreshold: 0.2,
  maxForeignFailures: 2,
  foreignSuccessesForGeneralization: 2,
};

export type TransferDecision = 'keep-scoped' | 'promote-global' | 're-scope' | 'abstain';

export interface TransferEvaluation {
  memoryId: string;
  decision: TransferDecision;
  /** Target taskType scope after the decision (undefined = global). */
  targetTaskType?: string;
  /** Foreign task types where the lesson helped. */
  foreignSuccesses: string[];
  /** Foreign task types where the lesson was present in a failing run. */
  foreignFailures: string[];
  /** Specificity score: fraction of lesson tokens that are task-type jargon. */
  specificity: number;
  explanation: string;
}

/** Specificity heuristic: ratio of rare tokens (not in a stopword/common list and length ≥ 6). */
function specificityOf(lesson: string): number {
  const tokens = tokenize(lesson);
  if (tokens.length === 0) return 0;
  const rare = tokens.filter((t) => t.length >= 6).length;
  return clamp(rare / tokens.length, 0, 1);
}

function relevanceTo(lesson: string, episode: EpisodeRecord): number {
  const lt = new Set(tokenize(lesson));
  const et = new Set(tokenize(`${episode.taskInput} ${episode.taskOutput}`));
  if (lt.size === 0) return 0;
  let hit = 0;
  for (const t of lt) if (et.has(t)) hit++;
  return hit / lt.size;
}

/**
 * Transfer analyzer. Consumes the lesson memory corpus plus subsequent episode
 * history and emits scope decisions. Callers apply decisions to the store.
 */
export class LessonTransferAnalyzer {
  private readonly opts: Required<TransferOptions>;
  constructor(options: TransferOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /**
   * Evaluate every task-type-scoped lesson against episodes of *other* task
   * types that were relevant to the lesson's content.
   */
  analyze(lessons: MemoryItem[], episodes: EpisodeRecord[], signal?: AbortSignal): TransferEvaluation[] {
    const scoped = lessons.filter((m) => m.kind === 'lesson' && m.taskType && !m.pinned);
    const out: TransferEvaluation[] = [];
    for (const lesson of scoped) {
      signal?.throwIfAborted();
      const foreignSuccesses = new Set<string>();
      const foreignFailures = new Set<string>();
      for (const ep of episodes) {
        if (ep.taskType === lesson.taskType) continue;
        const rel = relevanceTo(lesson.content, ep);
        if (rel < this.opts.relevanceThreshold) continue;
        if (ep.outcome === 'success') foreignSuccesses.add(ep.taskType);
        else if (ep.outcome === 'failure') foreignFailures.add(ep.taskType);
      }
      const specificity = specificityOf(lesson.content);
      let decision: TransferDecision;
      let explanation: string;
      if (foreignSuccesses.size + foreignFailures.size === 0) {
        decision = 'abstain';
        explanation = `no relevant foreign-type episodes yet (specificity=${specificity.toFixed(2)})`;
      } else if (foreignFailures.size >= this.opts.maxForeignFailures && foreignSuccesses.size === 0) {
        decision = 're-scope';
        explanation = `failed in ${[...foreignFailures].join(', ')} — re-scoping to '${lesson.taskType}'`;
      } else if (foreignSuccesses.size >= this.opts.foreignSuccessesForGeneralization && specificity < 0.6) {
        decision = 'promote-global';
        explanation = `helped in ${[...foreignSuccesses].join(', ')} and is type-agnostic (specificity=${specificity.toFixed(2)})`;
      } else {
        decision = 'keep-scoped';
        explanation = `evidence mixed (${foreignSuccesses.size}✓ / ${foreignFailures.size}✗ foreign) — keep scoped to '${lesson.taskType}'`;
      }
      out.push({
        memoryId: lesson.id,
        decision,
        targetTaskType: decision === 're-scope' ? lesson.taskType : decision === 'promote-global' ? undefined : lesson.taskType,
        foreignSuccesses: [...foreignSuccesses],
        foreignFailures: [...foreignFailures],
        specificity,
        explanation,
      });
    }
    return out;
  }

  /**
   * Negative-transfer guard for prompt assembly: given a candidate lesson list
   * and the current task type, return only lessons safe to inject (global, or
   * scoped to the task type, never re-scoped away from it).
   */
  static filterForTaskType(lessons: MemoryItem[], taskType?: string): MemoryItem[] {
    if (!taskType) return lessons.filter((l) => !l.taskType);
    return lessons.filter((l) => !l.taskType || l.taskType === taskType);
  }
}
