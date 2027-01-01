// Self-refinement loop over team answers (MASS refinement stage): iteratively
// draft → critique → revise with explicit stop conditions (score plateau,
// token ceiling, max iterations). Pure orchestration over a ModelClient.

import { checkAbort, estimateTokens } from '../base.js';
import type { ModelClient, CompletionRequest } from '../ports.js';
import type { Task } from '../base.js';

export interface RefineIteration {
  readonly iteration: number;
  readonly draft: string;
  readonly critique?: string;
  readonly score?: number;
  readonly tokens: number;
}

export interface RefineResult {
  readonly finalDraft: string;
  readonly iterations: readonly RefineIteration[];
  readonly stoppedReason: 'max-iterations' | 'plateau' | 'token-cap' | 'score-target' | 'aborted';
  readonly tokensSpent: number;
}

export interface RefineOptions {
  readonly maxIterations: number;
  readonly tokenCap: number;
  readonly scoreTarget?: number;
  readonly plateauEpsilon: number;
  readonly draftSystem?: string;
  readonly critiqueSystem?: string;
}

export const DEFAULT_REFINE_OPTIONS: RefineOptions = {
  maxIterations: 4,
  tokenCap: 8000,
  scoreTarget: 0.95,
  plateauEpsilon: 0.02,
  draftSystem: 'You are an expert executor. Produce the best possible answer.',
  critiqueSystem: 'You are a strict critic. List concrete, actionable flaws in the draft.',
};

/** Score extractor: expects "SCORE: <0..1>" at the end of a critique, else lexical heuristic. */
export function extractCritiqueScore(critique: string): number {
  const m = critique.match(/score\s*[:\-]\s*(0?\.\d+|1(?:\.0+)?|0)\b/i);
  if (m) {
    const v = parseFloat(m[1]!);
    return Math.max(0, Math.min(1, v));
  }
  // heuristic: fewer flagged issues → higher score
  const issues = (critique.match(/^\s*(?:[-*]|\d+[.)])\s+/gm) ?? []).length;
  return Math.max(0.1, Math.min(0.9, 0.9 - issues * 0.1));
}

export class SelfRefineLoop {
  constructor(
    private readonly model: ModelClient,
    private readonly options: Partial<RefineOptions> = {},
  ) {}

  private get cfg(): RefineOptions {
    return { ...DEFAULT_REFINE_OPTIONS, ...this.options };
  }

  /** Run the refine loop on a task with an optional initial draft. */
  async run(task: Task, initialDraft?: string, signal?: AbortSignal): Promise<RefineResult> {
    checkAbort(signal);
    const cfg = this.cfg;
    const iterations: RefineIteration[] = [];
    let tokensSpent = 0;
    let draft = initialDraft ?? (await this.initialDraft(task, signal));
    let stoppedReason: RefineResult['stoppedReason'] = 'max-iterations';
    let bestScore = -1;

    for (let i = 1; i <= cfg.maxIterations; i++) {
      checkAbort(signal);
      const iterTokensBefore = tokensSpent;
      const critique = await this.critique(task, draft, signal);
      const score = extractCritiqueScore(critique);
      const revised = await this.revise(task, draft, critique, signal);
      tokensSpent =
        tokensSpent +
        estimateTokens(critique) +
        estimateTokens(revised) +
        estimateTokens(draft);
      const tokens = tokensSpent - iterTokensBefore;
      iterations.push({ iteration: i, draft, critique, score, tokens });
      draft = revised;

      if (cfg.scoreTarget !== undefined && score >= cfg.scoreTarget) {
        stoppedReason = 'score-target';
        break;
      }
      if (score <= bestScore + cfg.plateauEpsilon && bestScore >= 0) {
        stoppedReason = 'plateau';
        // keep the revised draft (score within epsilon of best) and stop
        break;
      }
      bestScore = Math.max(bestScore, score);
      if (tokensSpent >= cfg.tokenCap) {
        stoppedReason = 'token-cap';
        break;
      }
    }

    return {
      finalDraft: draft,
      iterations,
      stoppedReason,
      tokensSpent,
    };
  }

  private async initialDraft(task: Task, signal?: AbortSignal): Promise<string> {
    const req: CompletionRequest = {
      system: this.cfg.draftSystem,
      messages: [{ role: 'user', content: `Task: ${task.description}${task.expected ? `\n\nExpected: ${task.expected}` : ''}\n\nDraft your answer.` }],
      maxTokens: 1024,
    };
    const resp = await this.model.complete(req, signal);
    return resp.text.trim();
  }

  private async critique(task: Task, draft: string, signal?: AbortSignal): Promise<string> {
    const req: CompletionRequest = {
      system: this.cfg.critiqueSystem,
      messages: [{
        role: 'user',
        content: `Task: ${task.description}\n\nDraft:\n${draft}\n\nCritique it and end with "SCORE: <0..1>" for overall quality.`,
      }],
      maxTokens: 512,
    };
    const resp = await this.model.complete(req, signal);
    return resp.text.trim();
  }

  private async revise(task: Task, draft: string, critique: string, signal?: AbortSignal): Promise<string> {
    const req: CompletionRequest = {
      system: this.cfg.draftSystem,
      messages: [{
        role: 'user',
        content: `Task: ${task.description}\n\nPrevious draft:\n${draft}\n\nCritique:\n${critique}\n\nProduce an improved final draft addressing every critique point.`,
      }],
      maxTokens: 1024,
    };
    const resp = await this.model.complete(req, signal);
    return resp.text.trim();
  }
}

/** Pick the best iteration by score (for export: the draft to keep). */
export function bestIteration(iterations: readonly RefineIteration[]): RefineIteration | undefined {
  return [...iterations]
    .filter((i) => i.score !== undefined)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
}
