// LLM-judged quality scoring for curation: rubric-based trajectory grading
// through the ModelClient port with deterministic caching and score clamps.

import type { Task, Trajectory } from '../base.js';
import type { ModelClient } from '../ports.js';
import { estimateTokens, checkAbort } from '../base.js';
import { sha256Hex } from '../util.js';
import { heuristicQualityScore } from './filters.js';

export interface QualityRubric {
  readonly correctnessWeight: number; // default 0.4
  readonly reasoningWeight: number; // default 0.3
  readonly efficiencyWeight: number; // default 0.3
  readonly maxJudgeTokens: number; // default 256
}

export const DEFAULT_RUBRIC: Readonly<QualityRubric> = {
  correctnessWeight: 0.4,
  reasoningWeight: 0.3,
  efficiencyWeight: 0.3,
  maxJudgeTokens: 256,
};

export interface QualityVerdict {
  readonly trajectoryId: string;
  readonly score: number; // 0..1
  readonly dimensions: { readonly correctness: number; readonly reasoning: number; readonly efficiency: number };
  readonly judge: 'llm' | 'heuristic' | 'cache';
  readonly reason?: string;
}

const JUDGE_SYSTEM = [
  'You are a strict trajectory quality judge.',
  'Grade the agent trajectory on three dimensions, each 0..1:',
  'correctness (did it solve the task), reasoning (are thoughts coherent and useful),',
  'efficiency (are steps minimal and purposeful).',
  'Reply with EXACTLY one line: "C=<x> R=<x> E=<x>" where each <x> is a number 0..1.',
].join(' ');

/** Render a trajectory as compact judge input. */
export function trajectoryForJudge(t: Trajectory): string {
  const lines = t.steps.map((s) =>
    `[${s.index}] ${s.role} action=${s.action}${s.thought ? ` thought=${s.thought}` : ''}${s.observation ? ` obs=${s.observation}` : ''}`,
  );
  return `Task: ${t.taskId}\nSuccess: ${t.outcome.success}\nSteps: ${t.steps.length}\n${lines.join('\n')}`;
}

/** Parse "C=0.8 R=0.6 E=0.7" style judge replies. */
export function parseJudgeReply(text: string): { correctness: number; reasoning: number; efficiency: number } | undefined {
  const m = text.match(/C\s*=\s*([01]?\.?\d+)\s+R\s*=\s*([01]?\.?\d+)\s+E\s*=\s*([01]?\.?\d+)/i);
  if (!m) return undefined;
  const clamp = (x: string) => Math.min(1, Math.max(0, parseFloat(x)));
  return { correctness: clamp(m[1]), reasoning: clamp(m[2]), efficiency: clamp(m[3]) };
}

export class LlmQualityScorer {
  private readonly cache = new Map<string, QualityVerdict>();
  private readonly rubric: QualityRubric;

  constructor(
    private readonly model: ModelClient | undefined,
    rubric: Partial<QualityRubric> = {},
  ) {
    this.rubric = { ...DEFAULT_RUBRIC, ...rubric };
  }

  /** Score one trajectory: LLM judge when available, heuristic otherwise. */
  async score(t: Trajectory, task?: Task, signal?: AbortSignal): Promise<QualityVerdict> {
    const cacheKey = sha256Hex(trajectoryForJudge(t));
    const cached = this.cache.get(cacheKey);
    if (cached) return { ...cached, judge: 'cache' };

    if (!this.model) {
      const heuristic: QualityVerdict = {
        trajectoryId: t.id,
        score: heuristicQualityScore(t),
        dimensions: {
          correctness: t.outcome.success ? 1 : 0,
          reasoning: heuristicQualityScore(t),
          efficiency: Math.min(1, 500 / Math.max(1, t.tokensSpent / Math.max(1, t.steps.length))),
        },
        judge: 'heuristic',
      };
      this.cache.set(cacheKey, heuristic);
      return heuristic;
    }

    checkAbort(signal);
    const user = [
      trajectoryForJudge(t),
      task ? `Task description: ${task.description}` : '',
      task?.expected ? `Expected outcome hint: ${task.expected}` : '',
    ].filter(Boolean).join('\n');

    const reply = await this.model.complete(
      { system: JUDGE_SYSTEM, messages: [{ role: 'user', content: user }], maxTokens: this.rubric.maxJudgeTokens, temperature: 0 },
      signal,
    );
    const parsed = parseJudgeReply(reply.text);
    const verdict: QualityVerdict = parsed
      ? {
          trajectoryId: t.id,
          score: clamp01(
            parsed.correctness * this.rubric.correctnessWeight +
            parsed.reasoning * this.rubric.reasoningWeight +
            parsed.efficiency * this.rubric.efficiencyWeight,
          ),
          dimensions: parsed,
          judge: 'llm',
        }
      : {
          trajectoryId: t.id,
          score: heuristicQualityScore(t),
          dimensions: { correctness: t.outcome.success ? 1 : 0, reasoning: 0, efficiency: 0 },
          judge: 'heuristic',
          reason: `unparseable judge reply: ${reply.text.slice(0, 80)}`,
        };
    this.cache.set(cacheKey, verdict);
    return verdict;
  }

  /** Score a batch, writing qualityScore back into trajectory outcomes. */
  async scoreAll(trajectories: readonly Trajectory[], tasks: ReadonlyMap<string, Task>, signal?: AbortSignal): Promise<readonly QualityVerdict[]> {
    const out: QualityVerdict[] = [];
    for (const t of trajectories) {
      out.push(await this.score(t, tasks.get(t.taskId), signal));
    }
    return out;
  }

  /** Estimated token cost of judging a batch (for budget planning). */
  estimateBatchTokens(trajectories: readonly Trajectory[]): number {
    return trajectories.reduce((acc, t) => acc + estimateTokens(trajectoryForJudge(t)) + 64, 0);
  }

  cacheSize(): number {
    return this.cache.size;
  }
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
