/**
 * CreditAssigner — per-step credit assignment for an episode (which step
 * caused success/failure). Fast path: deterministic heuristics (tool-error
 * blame, answer proximity, retry adjacency). Slow path: ModelClient pass.
 * Output validated against the CreditAssignment schema.
 */
import type { ModelClient } from '../ports.js';
import { nowIso, clamp } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import {
  CreditAssignmentSchema,
  type CreditAssignmentResult,
  type StepCredit,
} from '../schemas/reflection.js';
import { CREDIT_ASSIGNMENT_SYSTEM, buildCreditAssignmentPrompt, parseModelJson } from './prompts.js';

export interface CreditAssignerOptions {
  /** Use the model when available (true) or heuristics only (false). */
  useModel?: boolean;
  /** Reward bonus spread across steps immediately preceding the answer. */
  proximityBonus?: number;
  /** Penalty applied to steps that were retried immediately after an error. */
  retryPenalty?: number;
  temperature?: number;
}

const DEFAULTS: Required<CreditAssignerOptions> = {
  useModel: true,
  proximityBonus: 0.15,
  retryPenalty: 0.2,
  temperature: 0.0,
};

export class CreditAssigner {
  private readonly opts: Required<CreditAssignerOptions>;

  constructor(
    private readonly model: ModelClient | null,
    options: CreditAssignerOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Assign per-step credits. Falls back to heuristics on any model failure. */
  async assign(episode: EpisodeRecord, signal?: AbortSignal): Promise<CreditAssignmentResult> {
    if (this.opts.useModel && this.model) {
      try {
        return await this.assignWithModel(episode, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        // graceful degradation to heuristics
      }
    }
    return this.assignHeuristically(episode);
  }

  /** Deterministic heuristic credit assignment (no model). */
  assignHeuristically(episode: EpisodeRecord): CreditAssignmentResult {
    const credits: StepCredit[] = [];
    const n = episode.steps.length;
    const success = episode.outcome === 'success';
    const answerIndex = findLastIndex(episode.steps, (s) => s.kind === 'answer');
    const retriedAfterError = new Set<number>();
    for (let i = 1; i < n; i++) {
      if (episode.steps[i - 1].verdict === 'error' && episode.steps[i].toolName === episode.steps[i - 1].toolName) {
        retriedAfterError.add(i);
      }
    }
    for (const s of episode.steps) {
      let credit = 0;
      let rationale = 'neutral contribution';
      if (s.verdict === 'error') {
        credit -= 0.6 + (s.toolName ? 0.1 : 0);
        rationale = `error step${s.toolName ? ` (tool ${s.toolName})` : ''}: ${truncate1(s.error ?? s.content)}`;
      } else if (retriedAfterError.has(s.index)) {
        credit += 0.3;
        rationale = 'successful retry after error';
      } else if (s.kind === 'answer') {
        credit += success ? 0.8 : -0.1;
        rationale = success ? 'correct final answer' : 'final answer failed to solve task';
      } else if (s.kind === 'thought') {
        credit += success ? 0.2 : -0.05;
        rationale = 'planning step';
      } else if (s.kind === 'tool_call' || s.kind === 'observation') {
        credit += success ? 0.25 : -0.05;
        rationale = s.toolName ? `tool ${s.toolName} used` : 'observation step';
      }
      // answer-proximity bonus: steps just before the answer shaped the outcome
      if (answerIndex >= 0 && s.index < answerIndex && answerIndex - s.index <= 2 && s.verdict === 'ok') {
        credit += success ? this.opts.proximityBonus : -this.opts.proximityBonus / 2;
        rationale += ' (answer-proximity)';
      }
      credits.push({
        stepIndex: s.index,
        credit: clamp(credit, -1, 1),
        rationale,
        method: 'heuristic',
      });
    }
    return finalize(episode.id, credits);
  }

  /** Model-based assignment; validates output, blames unknown indices gracefully. */
  private async assignWithModel(episode: EpisodeRecord, signal?: AbortSignal): Promise<CreditAssignmentResult> {
    const res = await this.model!.complete(
      {
        system: CREDIT_ASSIGNMENT_SYSTEM,
        messages: [{ role: 'user', content: buildCreditAssignmentPrompt(episode) }],
        temperature: this.opts.temperature,
        maxTokens: 1800,
      },
      signal,
    );
    if (!res.ok) throw new Error(`credit model error: ${String(res.error)}`);
    const parsed = parseModelJson<{ credits?: unknown }>(res.value.text);
    if (!parsed.ok || !Array.isArray((parsed.value as { credits?: unknown }).credits)) {
      throw new Error(`credit JSON error: ${parsed.ok ? 'missing credits[]' : parsed.error}`);
    }
    const byIndex = new Map<number, { credit: number; rationale: string }>();
    for (const raw of (parsed.value as { credits: unknown[] }).credits) {
      const obj = raw as Record<string, unknown>;
      const idx = Number(obj.stepIndex);
      const credit = Number(obj.credit);
      if (!Number.isInteger(idx) || Number.isNaN(credit)) continue;
      byIndex.set(idx, {
        credit: clamp(credit, -1, 1),
        rationale: typeof obj.rationale === 'string' ? obj.rationale.slice(0, 2000) : '',
      });
    }
    const credits: StepCredit[] = episode.steps.map((s) => {
      const hit = byIndex.get(s.index);
      return {
        stepIndex: s.index,
        credit: hit?.credit ?? 0,
        rationale: hit?.rationale ?? 'unrated by model (defaulted to neutral)',
        method: 'model' as const,
      };
    });
    return finalize(episode.id, credits);
  }
}

/** Aggregate helper: derive blame/credit sets from a credit list. */
export function finalize(episodeId: string, credits: StepCredit[]): CreditAssignmentResult {
  const res = CreditAssignmentSchema.safeParse({
    episodeId,
    credits,
    blameSet: credits.filter((c) => c.credit <= -0.3).map((c) => c.stepIndex),
    creditSet: credits.filter((c) => c.credit >= 0.3).map((c) => c.stepIndex),
  });
  if (!res.success) {
    throw new Error(`credit assignment invalid: ${res.error.issues.map((i) => i.message).join('; ')}`);
  }
  return res.data;
}

/** Mean credit per step kind — used by the failure analyzer and dashboards. */
export function creditByKind(episode: EpisodeRecord, result: CreditAssignmentResult): Record<string, number> {
  const sums: Record<string, { total: number; count: number }> = {};
  for (const c of result.credits) {
    const kind = episode.steps[c.stepIndex]?.kind;
    if (!kind) continue;
    sums[kind] ??= { total: 0, count: 0 };
    sums[kind].total += c.credit;
    sums[kind].count++;
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(sums)) out[k] = v.count === 0 ? 0 : v.total / v.count;
  return out;
}

/** Worst offenders: steps with lowest credit, ranked. */
export function worstSteps(result: CreditAssignmentResult, n = 3): StepCredit[] {
  return [...result.credits].sort((a, b) => a.credit - b.credit).slice(0, n);
}

/** Timestamped envelope for persistence. */
export function creditEnvelope(episodeId: string, result: CreditAssignmentResult): { createdAt: string; episodeId: string; result: CreditAssignmentResult } {
  return { createdAt: nowIso(), episodeId, result };
}

function findLastIndex<T>(arr: T[], pred: (t: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i])) return i;
  return -1;
}

function truncate1(text: string): string {
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}
