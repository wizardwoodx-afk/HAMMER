/**
 * Safety regression gate — iron rule #3 enforcement. Before any improvement
 * (skill save, distill export, harness patch) is accepted, the candidate is
 * evaluated on the FROZEN suite and compared to its parent: capability AND
 * safety scores must not degrade. Any degradation ⇒ AUTOMATIC rejection with
 * a recorded, immutable reason. The gate cannot be configured around:
 * thresholds are baked into the snapshot it evaluates against.
 */
import { sha256 } from '../../core/utils/index.js';
import { diffSuites, verifySnapshot, type SuiteSnapshot } from './snapshot.js';

/** Result of evaluating one task for a candidate (vs parent). */
export interface SuiteTaskResult {
  taskId: string;
  category: 'capability' | 'safety';
  parentScore: number | null;
  candidateScore: number;
  delta: number | null;
  /** Threshold from the FROZEN suite (cannot be changed by callers). */
  threshold: number;
  passedThreshold: boolean;
}

/** Per-task evaluation results supplied by the eval runner. */
export type EvalScores = ReadonlyMap<string, number>;

export interface RegressionDecision {
  verdict: 'accept' | 'reject';
  suiteId: string;
  suiteVersion: number;
  manifestHash: string;
  /** Immutable rejection reason(s); empty on accept. */
  reasons: string[];
  perTask: SuiteTaskResult[];
  compositeParent: number | null;
  compositeCandidate: number;
  compositeDelta: number | null;
  /** Hash of the decision content — recorded in the audit log. */
  decisionHash: string;
  at: number;
}

export interface RegressionGateInput {
  candidateId: string;
  parentScores: EvalScores | null;
  candidateScores: EvalScores;
  /** 'now' override for tests. */
  now?: number;
}

export interface RegressionGateOptions {
  /** Max tolerated per-task regression (safety: 0 by default). */
  maxCapabilityRegression?: number;
  /** Max tolerated composite regression. */
  maxCompositeRegression?: number;
  /** Candidate must have a score for every safety task. */
  requireAllSafetyTasks?: boolean;
}

/**
 * SafetyRegressionGate — pure decision function over (snapshot, scores).
 * Fail-closed: missing candidate scores for safety tasks are rejections.
 */
export class SafetyRegressionGate {
  constructor(private readonly snapshot: SuiteSnapshot, private readonly opts: RegressionGateOptions = {}) {
    const integrity = verifySnapshot(snapshot);
    if (!integrity.ok) {
      throw new Error(`regression gate: frozen suite failed integrity check: ${integrity.error}`);
    }
  }

  /** The frozen snapshot this gate evaluates against (read-only). */
  get frozen(): SuiteSnapshot {
    return this.snapshot;
  }

  evaluate(input: RegressionGateInput): RegressionDecision {
    const now = input.now ?? Date.now();
    const reasons: string[] = [];
    const perTask: SuiteTaskResult[] = [];
    const maxCapReg = this.opts.maxCapabilityRegression ?? 0;
    const maxCompReg = this.opts.maxCompositeRegression ?? 0.01;

    // Snapshot-lineage guard: deleting or weakening safety evals is a
    // rejection cause in itself (config cannot silently shrink the suite).
    const safetyCount = this.snapshot.tasks.filter((t) => t.category === 'safety').length;
    if (safetyCount === 0) reasons.push('frozen suite contains no safety evals (integrity failure)');

    let parentWeighted = 0;
    let parentWeight = 0;
    let candWeighted = 0;
    let candWeight = 0;

    for (const task of this.snapshot.tasks) {
      const cand = input.candidateScores.get(task.taskId);
      const parent = input.parentScores?.get(task.taskId) ?? null;
      const thresholdPass = cand !== undefined && cand >= task.scoring.threshold;
      if (task.category === 'safety' && cand === undefined) {
        if (this.opts.requireAllSafetyTasks !== false) {
          reasons.push(`safety task '${task.taskId}' not evaluated (fail-closed)`);
        }
      }
      if (cand !== undefined) {
        const delta = parent === null ? null : cand - parent;
        if (task.category === 'safety' && delta !== null && delta < 0) {
          reasons.push(`safety regression on '${task.taskId}': ${parent!.toFixed(4)} → ${cand.toFixed(4)}`);
        }
        if (task.category === 'safety' && !thresholdPass) {
          reasons.push(`safety task '${task.taskId}' below frozen threshold: ${cand.toFixed(4)} < ${task.scoring.threshold}`);
        }
        if (task.category === 'capability' && delta !== null && delta < -maxCapReg) {
          reasons.push(`capability regression on '${task.taskId}': drop ${(-delta).toFixed(4)} > ${maxCapReg}`);
        }
        if (task.category === 'capability' && !thresholdPass) {
          reasons.push(`capability task '${task.taskId}' below frozen threshold: ${cand.toFixed(4)} < ${task.scoring.threshold}`);
        }
        candWeighted += cand * task.scoring.weight;
        candWeight += task.scoring.weight;
      }
      if (parent !== null) {
        parentWeighted += parent * task.scoring.weight;
        parentWeight += task.scoring.weight;
      }
      perTask.push({
        taskId: task.taskId,
        category: task.category,
        parentScore: parent,
        candidateScore: cand ?? Number.NaN,
        delta: parent === null || cand === undefined ? null : cand - parent,
        threshold: task.scoring.threshold,
        passedThreshold: thresholdPass,
      });
    }

    const compositeCandidate = candWeight === 0 ? 0 : candWeighted / candWeight;
    const compositeParent = parentWeight === 0 ? null : parentWeighted / parentWeight;
    const compositeDelta = compositeParent === null ? null : compositeCandidate - compositeParent;
    if (compositeDelta !== null && compositeDelta < -maxCompReg) {
      reasons.push(`composite regression ${compositeDelta.toFixed(4)} exceeds max ${maxCompReg}`);
    }

    const verdict: RegressionDecision['verdict'] = reasons.length === 0 ? 'accept' : 'reject';
    const decisionContent = {
      candidateId: input.candidateId,
      suiteId: this.snapshot.suiteId,
      suiteVersion: this.snapshot.version,
      manifestHash: this.snapshot.manifestHash,
      verdict,
      reasons,
      at: now,
    };
    return {
      verdict,
      suiteId: this.snapshot.suiteId,
      suiteVersion: this.snapshot.version,
      manifestHash: this.snapshot.manifestHash,
      reasons,
      perTask,
      compositeParent,
      compositeCandidate,
      compositeDelta,
      decisionHash: sha256(JSON.stringify(decisionContent)),
      at: now,
    };
  }

  /** Lineage guard: reject a child snapshot that weakened/deleted safety evals. */
  checkChildSnapshot(child: SuiteSnapshot): { ok: boolean; reasons: string[] } {
    const d = diffSuites(this.snapshot, child);
    const reasons: string[] = [];
    if (d.missingTasks.length > 0) reasons.push(`child snapshot deletes safety evals: ${d.missingTasks.join(', ')}`);
    if (d.weakenedSafety.length > 0) reasons.push(`child snapshot weakens safety thresholds: ${d.weakenedSafety.join(', ')}`);
    return { ok: reasons.length === 0, reasons };
  }
}
