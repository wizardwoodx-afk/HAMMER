/**
 * Prompt-evolution pipeline: candidate system-prompt patches (from
 * AdapterDeltaBuilder fewshot updates) are A/B evaluated across epochs and
 * the winner is promoted — a hill-climbing outer loop over the prompt space,
 * consistent with SAGE's self-improvement of policy prompts (arXiv:2512.17102)
 * and prompt-optimization practice (DSPy-style metric-driven selection).
 */
import type { PromptAdapterDelta } from '../types.js';

export interface PromptCandidate {
  readonly delta: PromptAdapterDelta;
  /** System-prompt text this candidate produces when applied. */
  readonly renderedPrompt: string;
  /** Eval success rate observed with this prompt active. */
  readonly evalSuccessRate: number;
  readonly evalEpoch: number;
}

export interface PromptEvolutionConfig {
  /** Candidates kept in the archive (best-N archive). */
  readonly archiveSize: number;
  /** Min eval improvement over the incumbent to switch (hysteresis). */
  readonly minImprovement: number;
  /** An incumbent must serve ≥ this many evals before it can be replaced. */
  readonly minEvalExposure: number;
}

export const DEFAULT_PROMPT_EVOLUTION_CONFIG: PromptEvolutionConfig = {
  archiveSize: 8,
  minImprovement: 0.02,
  minEvalExposure: 1,
};

export interface AppliedPatch {
  readonly basePrompt: string;
  readonly patch: PromptAdapterDelta;
  readonly result: string;
}

/** Applies a system-prompt patch: appends sections / replaces fully. */
export function applySystemPromptPatch(basePrompt: string, delta: PromptAdapterDelta): string {
  if (delta.kind === 'system-prompt-patch' && delta.systemPromptPatch !== undefined) {
    return `${basePrompt.trim()}\n\n${delta.systemPromptPatch.trim()}`.trim();
  }
  if (delta.kind === 'fewshot-update' && delta.fewshotAdditions !== undefined && delta.fewshotAdditions.length > 0) {
    const section = ['## Exemplars', ...delta.fewshotAdditions.map((f) => `- [${f.taskId}] ${f.exemplar}`)].join('\n');
    return `${basePrompt.trim()}\n\n${section}`;
  }
  return basePrompt;
}

/**
 * Tracks the prompt lineage: incumbent prompt + challenger candidates with
 * their eval scores; promotes challengers on a significant improvement.
 */
export class PromptEvolutionTracker {
  private incumbent: PromptCandidate | undefined;
  private readonly archive: PromptCandidate[] = [];
  private incumbentExposure = 0;
  private generation = 0;

  constructor(private readonly config: PromptEvolutionConfig = DEFAULT_PROMPT_EVOLUTION_CONFIG) {}

  /** Seeds the tracker with the baseline prompt (eval score 0 = unknown). */
  seed(basePrompt: string, epoch: number): void {
    if (this.incumbent !== undefined) return;
    this.incumbent = {
      delta: { deltaId: `baseline-gen0`, kind: 'system-prompt-patch', systemPromptPatch: basePrompt, derivedFromEpoch: epoch },
      renderedPrompt: basePrompt,
      evalSuccessRate: 0,
      evalEpoch: epoch,
    };
    this.incumbentExposure = 0;
  }

  /** Records an eval score for the incumbent (exposure bookkeeping). */
  recordIncumbentEval(successRate: number, epoch: number): void {
    if (this.incumbent === undefined) return;
    this.incumbent = { ...this.incumbent, evalSuccessRate: successRate, evalEpoch: epoch };
    this.incumbentExposure += 1;
  }

  /**
   * Offers a challenger. Accepted immediately only when the incumbent has
   * enough exposure and the challenger beats it by minImprovement; otherwise
   * the challenger enters the best-N archive for later reconsideration.
   */
  offerChallenger(candidate: PromptCandidate): { accepted: boolean; reason: string } {
    this.pushArchive(candidate);
    const incumbent = this.incumbent;
    if (incumbent === undefined) {
      this.promote(candidate);
      return { accepted: true, reason: 'no incumbent — first candidate promoted' };
    }
    if (this.incumbentExposure < this.config.minEvalExposure) {
      return { accepted: false, reason: `incumbent exposure ${this.incumbentExposure} < ${this.config.minEvalExposure}` };
    }
    if (candidate.evalSuccessRate <= incumbent.evalSuccessRate + this.config.minImprovement) {
      return { accepted: false, reason: `improvement ${(candidate.evalSuccessRate - incumbent.evalSuccessRate).toFixed(4)} ≤ ${this.config.minImprovement}` };
    }
    this.promote(candidate);
    return { accepted: true, reason: `improvement ${(candidate.evalSuccessRate - incumbent.evalSuccessRate).toFixed(4)} > ${this.config.minImprovement}` };
  }

  /** Reconsiders the archive: promotes the best archived candidate if it now beats the incumbent. */
  reconsiderArchive(): PromptCandidate | undefined {
    if (this.archive.length === 0 || this.incumbent === undefined) return undefined;
    const best = this.archive.reduce((a, b) => (b.evalSuccessRate > a.evalSuccessRate ? b : a));
    if (best.evalSuccessRate > this.incumbent.evalSuccessRate + this.config.minImprovement && this.incumbentExposure >= this.config.minEvalExposure) {
      this.promote(best);
      return best;
    }
    return undefined;
  }

  private pushArchive(candidate: PromptCandidate): void {
    this.archive.push(candidate);
    this.archive.sort((a, b) => b.evalSuccessRate - a.evalSuccessRate);
    if (this.archive.length > this.config.archiveSize) this.archive.length = this.config.archiveSize;
  }

  private promote(candidate: PromptCandidate): void {
    this.incumbent = candidate;
    this.incumbentExposure = 0;
    this.generation += 1;
  }

  get currentPrompt(): string | undefined {
    return this.incumbent?.renderedPrompt;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  get exposure(): number {
    return this.incumbentExposure;
  }

  archiveScores(): readonly { deltaId: string; score: number }[] {
    return this.archive.map((c) => ({ deltaId: c.delta.deltaId, score: c.evalSuccessRate }));
  }
}
