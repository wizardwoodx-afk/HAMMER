/**
 * Context-window management for long rollouts (chained SAGE tasks reuse q¹
 * transcripts inside q² prompts). Packs/truncates conversation history into a
 * token budget while preserving structural invariants: system prompt first,
 * tool-call/tool-result pairing, and a protected tail (most recent turns).
 */
import type { RolloutTurn } from '../types.js';

export interface ContextBudgetConfig {
  /** Token budget for the packed conversation. */
  readonly maxContextTokens: number;
  /** Minimum recent turns always kept verbatim at the tail. */
  readonly protectedTailTurns: number;
  /** Reserved headroom for the next completion (subtracted from budget). */
  readonly completionHeadroomTokens: number;
  /** Marker inserted in place of elided middle turns. */
  readonly elisionMarker: string;
}

export const DEFAULT_CONTEXT_BUDGET_CONFIG: ContextBudgetConfig = {
  maxContextTokens: 32_000,
  protectedTailTurns: 4,
  completionHeadroomTokens: 2_048,
  elisionMarker: '[…earlier turns elided]',
};

const ESTIMATOR_BASE = 4; // ~4 chars per token default

/** Estimates token count for a turn; trusts an explicit tokenCount when set. */
export function estimateTurnTokens(turn: RolloutTurn, charsPerToken = ESTIMATOR_BASE): number {
  if (turn.tokenCount > 0) return turn.tokenCount;
  let chars = turn.content.length;
  for (const call of turn.toolCalls ?? []) chars += call.name.length + call.argumentsJson.length + 8;
  return Math.ceil(chars / charsPerToken) + 3; // per-message framing overhead
}

export interface ContextPlan {
  readonly packedTurns: readonly RolloutTurn[];
  readonly estimatedTokens: number;
  readonly elidedTurns: number;
  /** True when the transcript fit without elision. */
  readonly fitVerbatim: boolean;
}

/** Validates the budget config invariants (positive, tail < total). */
export function validateBudgetConfig(config: ContextBudgetConfig): void {
  if (config.maxContextTokens <= config.completionHeadroomTokens) {
    throw new Error('context budget must exceed the completion headroom');
  }
  if (config.protectedTailTurns < 0) throw new Error('protectedTailTurns must be ≥ 0');
}

/**
 * Packs turns into the budget. Strategy (loss-minimizing, tool-contract-safe):
 *   1. Drop everything except the first system turn if needed to fit.
 *   2. Keep the protected tail verbatim.
 *   3. Keep as many oldest turns as fit, then insert ONE elision marker
 *      listing how many middle turns were dropped.
 *   4. A dangling assistant-tool-call immediately before the tail is kept with
 *      its tool result only if both fit — otherwise both are elided together
 *      so the executor never sees an unmatched call.
 */
export function packTurns(
  turns: readonly RolloutTurn[],
  config: Partial<ContextBudgetConfig> = {},
  charsPerToken = ESTIMATOR_BASE,
): ContextPlan {
  const cfg = { ...DEFAULT_CONTEXT_BUDGET_CONFIG, ...config };
  validateBudgetConfig(cfg);
  const budget = cfg.maxContextTokens - cfg.completionHeadroomTokens;
  const sizes = turns.map((t) => estimateTurnTokens(t, charsPerToken));
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total <= budget) {
    return { packedTurns: [...turns], estimatedTokens: total, elidedTurns: 0, fitVerbatim: true };
  }

  // Partition: system head, body, protected tail.
  const systemIdx = turns.findIndex((t) => t.role === 'system');
  const tailStart = Math.max(0, turns.length - cfg.protectedTailTurns);
  const tail = turns.slice(tailStart);
  const tailTokens = tail.reduce((a, t, i) => a + sizes[tailStart + i], 0);
  if (tailTokens > budget) {
    // Even the tail overflows: keep the final turn only, hard-truncated text.
    const last = turns[turns.length - 1];
    const allowance = Math.max(0, budget - 16) * charsPerToken;
    const truncated: RolloutTurn = { ...last, content: last.content.slice(0, allowance), tokenCount: budget - 16 };
    return { packedTurns: [truncated], estimatedTokens: sizes[sizes.length - 1], elidedTurns: turns.length - 1, fitVerbatim: false };
  }

  const head: RolloutTurn[] = [];
  let headTokens = 0;
  if (systemIdx >= 0 && systemIdx < tailStart) {
    head.push(turns[systemIdx]);
    headTokens += sizes[systemIdx];
  }

  // Dangling tool-call guard at the tail boundary: if the last body turn is an
  // assistant tool-call whose result sits in the tail, keep them paired.
  const body = turns.slice(systemIdx >= 0 ? systemIdx + 1 : 0, tailStart);
  const bodySizes = sizes.slice(systemIdx >= 0 ? systemIdx + 1 : 0, tailStart);
  if (body.length > 0) {
    const lastBody = body[body.length - 1];
    if ((lastBody.toolCalls?.length ?? 0) > 0) {
      // The paired tool result is the first tail turn; ensure the pair budget.
      const pairTokens = bodySizes[bodySizes.length - 1] + (sizes[tailStart] ?? 0);
      if (headTokens + pairTokens + tailTokens > budget) {
        body.pop();
        bodySizes.pop();
      }
    }
  }

  // Greedy oldest-first fill of the remaining body budget.
  const remaining = budget - headTokens - tailTokens;
  const keepBody: RolloutTurn[] = [];
  let used = 0;
  for (let i = 0; i < body.length; i += 1) {
    // Never split a call/result pair inside the body either.
    const isResult = body[i].role === 'tool';
    if (isResult && keepBody.length > 0 && keepBody[keepBody.length - 1].toolCalls !== undefined) {
      if (used + bodySizes[i] <= remaining) {
        keepBody.push(body[i]);
        used += bodySizes[i];
        continue;
      }
      // Drop the call too (previous kept turn).
      const dropped = keepBody.pop();
      if (dropped) used -= estimateTurnTokens(dropped, charsPerToken);
      continue;
    }
    if (used + bodySizes[i] <= remaining) {
      keepBody.push(body[i]);
      used += bodySizes[i];
    }
  }
  const elided = body.length - keepBody.length;
  const markerTokens = estimateTurnTokens({ role: 'user', content: cfg.elisionMarker, tokenCount: 0 }, charsPerToken);
  const packed: RolloutTurn[] = [
    ...head,
    ...(elided > 0 ? [{ role: 'user' as const, content: `[${elided} earlier turns elided to fit the context budget]`, tokenCount: 0 }] : []),
    ...keepBody,
    ...tail,
  ];
  const estimatedTokens = headTokens + (elided > 0 ? markerTokens : 0) + used + tailTokens;
  return { packedTurns: packed, estimatedTokens, elidedTurns: elided, fitVerbatim: false };
}

/** Sliding-window variant: keeps only the last K turns (plus system). Cheap path for replays. */
export function windowTurns(turns: readonly RolloutTurn[], maxTurns: number, config: Partial<ContextBudgetConfig> = {}): ContextPlan {
  const systemIdx = turns.findIndex((t) => t.role === 'system');
  const head = systemIdx >= 0 ? [turns[systemIdx]] : [];
  const bodyStart = systemIdx + 1;
  const body = turns.slice(bodyStart);
  const keep = body.slice(Math.max(0, body.length - maxTurns));
  const packed = [...head, ...keep];
  return {
    packedTurns: packed,
    estimatedTokens: packed.reduce((a, t) => a + estimateTurnTokens(t), 0),
    elidedTurns: body.length - keep.length,
    fitVerbatim: packed.length === turns.length,
  };
}
