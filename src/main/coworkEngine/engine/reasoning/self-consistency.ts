// ============================================================================
// DEEP REASONING — self-consistency engine (sample N, vote, consensus)
// ----------------------------------------------------------------------------
// Self-consistency treats reasoning as a sampling problem: run the
// chain-of-thought engine `rounds` times with a different emphasis and hotter
// temperature per round (diverse samples are the entire signal), then cluster
// the conclusions by normalized text and take the majority.
//
// Voting pipeline:
//   1. SAMPLE  — one cot chain per round with promptVariant injected; rounds
//      run sequentially so the trace stays ordered and transport concurrency
//      stays bounded.
//   2. CLUSTER — normalize each conclusion (lowercase, punctuation stripped
//      to spaces, whitespace collapsed, first 200 chars) and tally exact
//      matches; the cluster's representative is its first original text.
//   3. DECIDE  — top cluster >= 50%: its representative wins, confidence
//      majorityRatio * 0.9. Below 50%: one consensus vote call melds the top-2
//      candidates, confidence 0.6.
//
// Failure policy: an errored round is SKIPPED; fewer than 3 successful rounds
// is REASONING_NO_CONSENSUS. If the final meld call fails, the ensemble falls
// back to the plurality answer at a discounted confidence — discarding 3+
// successful rounds because the LAST adjudication hop failed is not useful.
// ============================================================================

import { completeJson } from './llm';
import { SC_VOTE_ROUNDS } from '../shared/domainConstants';
import { cot } from './chainOfThought';
import {
  domainError,
  err,
  ok,
  persistReasoningTrace,
  type ReasoningOutcome,
  type Result,
  type TraceRecord,
} from './types';
import {
  PROMPT_COST_MODEL,
  SCHEMA_HINTS,
  consensusVotePrompt,
  promptMessages,
  scVariant,
} from './prompts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ScSolveInput {
  readonly question: string;
  readonly workspaceId?: string;
  readonly runId?: string;
  /** Vote rounds; default SC_VOTE_ROUNDS (5), validated to an integer in [3, 7]. */
  readonly rounds?: number;
}

/** One round as recorded in the trace (ok rounds carry their cluster id). */
export type ScRoundRecord = {
  kind: 'round';
  round: number;
  emphasis: string;
  ok: boolean;
  conclusion: string;
  clusterId: number | null;
  cotTraceId: string | null;
  code: string | null;
};

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Below 3 successful rounds the vote cannot be trusted. */
const SC_MIN_SUCCESS = 3;
const ROUNDS_BOUNDS: Readonly<[number, number]> = [3, 7];
const CONCLUSION_PREVIEW_CAP = 300;
const REPRESENTATIVE_CAP = 200;
const ANSWER_CAP = 4_000;
/** Confidence factor when the meld call fails and plurality carries the answer. */
const MELD_FAILURE_FACTOR = 0.75;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Normalize a conclusion for exact-cluster voting: lowercase, punctuation
 * replaced by spaces, whitespace collapsed, first 200 chars. Punctuation is
 * replaced by (not deleted around) spaces so "3.5" and "35" never collide and
 * "e-mail" / "email" / "e mail" meet in the middle.
 */
function normalizeConclusion(conclusion: string): string {
  const lowered = conclusion
    .toLowerCase()
    .replace(/[.,/#!?$%^&*;:{}=\-_`~()"'<>[\]|+@\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return lowered.slice(0, 200);
}

// ---------------------------------------------------------------------------
// The self-consistency engine
// ---------------------------------------------------------------------------

export const sc = {
  /**
   * Solve by sampling the chain-of-thought engine and voting on conclusions.
   *
   * Confidence: majorityRatio * 0.9 when the top cluster holds the majority;
   * a fixed 0.6 when the answer had to be melded from the top-2; the
   * meld-failure plurality fallback pays a further 0.75 factor on top of the
   * ratio formula.
   */
  async solve(input: ScSolveInput): Promise<Result<ReasoningOutcome>> {
    const startedAt = Date.now();
    const question = input.question.trim();
    if (question.length === 0) {
      return err(domainError('INVALID_INPUT', 'sc.solve requires a non-empty question.', { details: { field: 'question' } }));
    }
    const rounds = input.rounds ?? SC_VOTE_ROUNDS;
    if (!Number.isInteger(rounds) || rounds < ROUNDS_BOUNDS[0] || rounds > ROUNDS_BOUNDS[1]) {
      return err(domainError('INVALID_INPUT', `sc.solve rounds must be an integer in [${ROUNDS_BOUNDS[0]}, ${ROUNDS_BOUNDS[1]}] (got ${rounds}).`, { details: { field: 'rounds', rounds } }));
    }

    const notes: string[] = [];
    const sampled: { round: number; label: string; ok: boolean; conclusion: string; cotTraceId: string | null; code: string | null }[] = [];
    let tokensUsed = 0;

    for (let round = 1; round <= rounds; round += 1) {
      const variant = scVariant(round);
      const outcome = await cot.solve({
        question,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
        promptVariant: round,
      });
      if (!outcome.ok) {
        const spent = outcome.error.details?.['tokensUsed'];
        if (typeof spent === 'number') tokensUsed += spent;
        sampled.push({ round, label: variant.label, ok: false, conclusion: '', cotTraceId: null, code: outcome.error.code });
        continue;
      }
      tokensUsed += outcome.value.tokensUsed;
      sampled.push({ round, label: variant.label, ok: true, conclusion: outcome.value.conclusion, cotTraceId: outcome.value.traceId, code: null });
    }

    const clusters: { id: number; norm: string; count: number; representative: string }[] = [];
    const clusterByNorm = new Map<string, number>();
    for (const sample of sampled) {
      if (!sample.ok) continue;
      const norm = normalizeConclusion(sample.conclusion);
      const existing = clusterByNorm.get(norm);
      if (existing !== undefined) {
        const cluster = clusters[existing];
        if (cluster) cluster.count += 1;
        continue;
      }
      clusterByNorm.set(norm, clusters.length);
      clusters.push({ id: clusters.length, norm, count: 1, representative: sample.conclusion });
    }

    const successful = sampled.filter((sample) => sample.ok).length;

    const persistAndFail = async (): Promise<Result<ReasoningOutcome>> => {
      const durationMs = Date.now() - startedAt;
      const trace: TraceRecord[] = [
        ...renderRoundRecords(sampled, clusterByNorm),
        { kind: 'tally', clusters: [], majorityRatio: 0, melded: false, reason: 'insufficient successful rounds' },
        ...notes.map((text) => ({ kind: 'note', text }) as TraceRecord),
      ];
      const failures = sampled
        .filter((sample) => !sample.ok)
        .map((sample) => `round ${sample.round}: ${sample.code ?? 'unknown'}`)
        .join('; ');
      await persistReasoningTrace({
        strategy: 'self_consistency',
        question,
        trace,
        conclusion: '',
        confidence: 0,
        tokensUsed,
        durationMs,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
      });
      return err(domainError(
        'REASONING_NO_CONSENSUS',
        `self-consistency could not vote: ${successful} of ${rounds} rounds succeeded (need >= ${SC_MIN_SUCCESS}).`,
        {
          details: {
            strategy: 'self_consistency',
            roundsRequested: rounds,
            roundsSucceeded: successful,
            failures: clip(failures, 400),
            tokensUsed,
          },
          retryable: true,
        },
      ));
    };

    if (successful < SC_MIN_SUCCESS) {
      return persistAndFail();
    }

    let topIndex = 0;
    for (let i = 1; i < clusters.length; i += 1) {
      const current = clusters[i];
      const best = clusters[topIndex];
      if (current !== undefined && best !== undefined && current.count > best.count) topIndex = i;
    }
    const top = clusters[topIndex];
    if (top === undefined) {
      return persistAndFail();
    }
    const majorityRatio = top.count / successful;

    let conclusion: string;
    let confidence: number;
    let melded = false;
    if (majorityRatio >= 0.5) {
      conclusion = top.representative;
      confidence = round2(majorityRatio * 0.9);
    } else {
      const ordered = clusters
        .map((cluster, index) => ({ cluster, index }))
        .sort((a, b) => b.cluster.count - a.cluster.count || a.index - b.index);
      const candidates = ordered.slice(0, 2).map((entry) => entry.cluster.representative);
      const voteCost = PROMPT_COST_MODEL.consensusVote;
      const response = await completeJson<unknown>({
        messages: promptMessages(consensusVotePrompt(question, candidates)),
        schemaHint: SCHEMA_HINTS.consensusVote,
        role: voteCost.role,
        maxTokens: voteCost.maxTokens,
        temperature: voteCost.temperature,
        runId: input.runId ?? null,
      });
      if (response.ok) {
        tokensUsed += response.value.usage.tokensIn + response.value.usage.tokensOut;
      }
      const parsed = response.ok ? response.value.parsed : null;
      const answer =
        parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)['answer']
          : undefined;
      if (typeof answer === 'string' && answer.trim().length > 0) {
        conclusion = clip(answer.trim(), ANSWER_CAP);
        confidence = 0.6;
        melded = true;
      } else {
        conclusion = top.representative;
        confidence = round2(majorityRatio * 0.9 * MELD_FAILURE_FACTOR);
        notes.push('consensus meld call failed or unparseable; plurality fallback applied');
      }
    }

    const durationMs = Date.now() - startedAt;
    const trace: TraceRecord[] = [
      ...renderRoundRecords(sampled, clusterByNorm),
      {
        kind: 'tally',
        clusters: clusters.map((cluster) => ({
          clusterId: cluster.id,
          count: cluster.count,
          representative: clip(cluster.representative, REPRESENTATIVE_CAP),
        })),
        majorityRatio: round2(majorityRatio),
        melded,
        reason: melded ? 'below-majority meld' : 'majority cluster',
      },
      ...notes.map((text) => ({ kind: 'note', text }) as TraceRecord),
    ];
    await persistReasoningTrace({
      strategy: 'self_consistency',
      question,
      trace,
      conclusion,
      confidence,
      tokensUsed,
      durationMs,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
    });
    return ok({
      conclusion,
      confidence,
      strategy: 'self_consistency',
      trace,
      tokensUsed,
      durationMs,
      traceId: 'unpersisted',
    });
  },
};

// ---------------------------------------------------------------------------
// Trace rendering
// ---------------------------------------------------------------------------

function renderRoundRecords(
  sampled: ReadonlyArray<{ round: number; label: string; ok: boolean; conclusion: string; cotTraceId: string | null; code: string | null }>,
  clusterByNorm: ReadonlyMap<string, number>,
): ScRoundRecord[] {
  return sampled.map((sample): ScRoundRecord => {
    if (!sample.ok) {
      return {
        kind: 'round',
        round: sample.round,
        emphasis: sample.label,
        ok: false,
        conclusion: '',
        clusterId: null,
        cotTraceId: sample.cotTraceId,
        code: sample.code,
      };
    }
    const norm = normalizeConclusion(sample.conclusion);
    const id = clusterByNorm.get(norm);
    return {
      kind: 'round',
      round: sample.round,
      emphasis: sample.label,
      ok: true,
      conclusion: clip(sample.conclusion, CONCLUSION_PREVIEW_CAP),
      clusterId: id !== undefined ? id : null,
      cotTraceId: sample.cotTraceId,
      code: null,
    };
  });
}
