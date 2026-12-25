// ============================================================================
// DEEP REASONING — hypothesis search engine (abductive)
// ----------------------------------------------------------------------------
// Abductive exploration in three stages:
//
//   1. GENERATE — 3-5 falsifiable candidate explanations, each shipping its
//      own falsifier (an unfalsifiable hypothesis cannot be evaluated against
//      evidence — it would sail through the evaluate stage saying nothing).
//   2. EVALUATE — exactly ONE call testing every hypothesis against the
//      joined evidence (capped at 3,000 chars inside the prompt builder),
//      producing per-hypothesis explanatory power, contradictions and a
//      verdict.
//   3. RANK    — supported first by explanatory power, then refuted, then
//      unresolved. The conclusion is composed programmatically (no extra LLM
//      hop): the winning hypothesis plus a synthesis sentence naming the
//      refuted ones and what evidence would decide the unresolved ones.
//
// Outcome branches:
//   * at least one supported: the top supported hypothesis wins; confidence
//     = its explanatoryPower * 0.85.
//   * ALL refuted: the conclusion states that and quotes the strongest
//     contradiction evidence (the highest-power refuted hypothesis's
//     contradictions, capped at 200 chars each).
//   * nothing supported (unresolved present): the leading candidate is named
//     with the evidence that would decide it; confidence = top power * 0.3.
// ============================================================================

import { completeJson } from './llm';
import {
  domainError,
  err,
  ok,
  persistReasoningTrace,
  type ErrorCode,
  type ReasoningOutcome,
  type Result,
  type TraceRecord,
} from './types';
import {
  PROMPT_COST_MODEL,
  SCHEMA_HINTS,
  hypothesisEvaluatePrompt,
  hypothesisGeneratePrompt,
  promptMessages,
} from './prompts';
import type { HypothesisCandidate } from './prompts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface HypothesisSolveInput {
  readonly question: string;
  /** 1-20 non-empty evidence statements (after trimming). */
  readonly evidence: ReadonlyArray<string>;
  readonly workspaceId?: string;
  readonly runId?: string;
}

/** A fully evaluated hypothesis (search state is immutable post-evaluation). */
export interface EvaluatedHypothesis {
  readonly index: number;
  readonly hypothesis: string;
  readonly falsifier: string;
  readonly rationale: string;
  readonly explanatoryPower: number;
  readonly verdict: 'supported' | 'refuted' | 'unresolved';
  readonly contradictions: ReadonlyArray<string>;
}

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

const EVIDENCE_MIN_ITEMS = 1;
const EVIDENCE_MAX_ITEMS = 20;
const EVIDENCE_ITEM_CAP = 1_000;
const HYPOTHESIS_TEXT_CAP = 500;
const FALSIFIER_CAP = 400;
const RATIONALE_CAP = 400;
const HYPOTHESIS_KEEP_CAP = 5;
const CONTRADICTION_CAP = 200;
const CONTRADICTION_KEEP_CAP = 5;
const SYNTHESIS_REFUTED_LISTED = 3;
const SYNTHESIS_UNRESOLVED_LISTED = 2;
const QUOTED_CONTRADICTIONS = 3;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

// ---------------------------------------------------------------------------
// Response narrowing
// ---------------------------------------------------------------------------

function isRawHypothesis(value: unknown): value is { hypothesis: string; falsifier: unknown; rationale: unknown } {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec['hypothesis'] === 'string' && rec['hypothesis'].trim().length > 0;
}

function isRawEvaluation(value: unknown): value is { index: number; explanatoryPower: unknown; verdict: string; contradictions: unknown } {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  const index = rec['index'];
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && typeof rec['verdict'] === 'string';
}

/** Normalize one raw evaluation entry; null when it must be dropped. */
function normalizeEvaluation(
  raw: { index: number; explanatoryPower: unknown; verdict: string; contradictions: unknown },
): { power: number; verdict: 'supported' | 'refuted' | 'unresolved'; contradictions: string[] } | null {
  if (raw.verdict !== 'supported' && raw.verdict !== 'refuted' && raw.verdict !== 'unresolved') return null;
  const powerRaw = raw.explanatoryPower;
  if (typeof powerRaw !== 'number' || !Number.isFinite(powerRaw)) return null;
  const contradictions: string[] = [];
  if (Array.isArray(raw.contradictions)) {
    for (const item of raw.contradictions) {
      if (contradictions.length >= CONTRADICTION_KEEP_CAP) break;
      if (typeof item !== 'string' || item.trim().length === 0) continue;
      contradictions.push(clip(item.trim(), CONTRADICTION_CAP));
    }
  }
  return {
    power: round2(Math.min(1, Math.max(0, powerRaw))),
    verdict: raw.verdict,
    contradictions,
  };
}

// ---------------------------------------------------------------------------
// The abductive hypothesis search engine
// ---------------------------------------------------------------------------

export const hypothesisSearch = {
  /**
   * Solve by generating falsifiable hypotheses, testing them against
   * evidence, and ranking by explanatory power.
   */
  async solve(input: HypothesisSolveInput): Promise<Result<ReasoningOutcome>> {
    const startedAt = Date.now();
    const question = input.question.trim();
    if (question.length === 0) {
      return err(domainError('INVALID_INPUT', 'hypothesisSearch.solve requires a non-empty question.', { details: { field: 'question' } }));
    }
    const evidence: string[] = [];
    for (const item of input.evidence) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed.length === 0) continue;
      evidence.push(clip(trimmed, EVIDENCE_ITEM_CAP));
    }
    if (evidence.length < EVIDENCE_MIN_ITEMS || evidence.length > EVIDENCE_MAX_ITEMS) {
      return err(domainError('INVALID_INPUT', `hypothesisSearch.solve requires ${EVIDENCE_MIN_ITEMS}-${EVIDENCE_MAX_ITEMS} non-empty evidence items (got ${evidence.length} after trimming).`, { details: { field: 'evidence', evidenceCount: evidence.length } }));
    }

    const records: TraceRecord[] = [];
    let tokensUsed = 0;

    const degrade = async (
      code: ErrorCode,
      message: string,
      retryable: boolean,
      extra?: Record<string, string | number | boolean | null>,
    ): Promise<Result<ReasoningOutcome>> => {
      const durationMs = Date.now() - startedAt;
      await persistReasoningTrace({
        strategy: 'hypothesis_search',
        question,
        trace: records,
        conclusion: '',
        confidence: 0,
        tokensUsed,
        durationMs,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
      });
      const details: Record<string, string | number | boolean | null> = {
        strategy: 'hypothesis_search',
        tokensUsed,
        ...(extra ?? {}),
      };
      return err(domainError(code, message, { details, retryable }));
    };

    records.push({ kind: 'evidence', items: evidence.length, chars: evidence.join(' ').length });

    const generateCost = PROMPT_COST_MODEL.hypothesisGenerate;
    const generateResponse = await completeJson<unknown>({
      messages: promptMessages(hypothesisGeneratePrompt(question, evidence)),
      schemaHint: SCHEMA_HINTS.hypothesisGenerate,
      role: generateCost.role,
      maxTokens: generateCost.maxTokens,
      temperature: generateCost.temperature,
      runId: input.runId ?? null,
    });
    if (!generateResponse.ok) {
      return degrade(generateResponse.error.code, `hypothesis generation failed: ${generateResponse.error.message}`, generateResponse.error.retryable, { stage: 'generate' });
    }
    tokensUsed += generateResponse.value.usage.tokensIn + generateResponse.value.usage.tokensOut;
    const generateParsed = generateResponse.value.parsed;
    if (generateParsed === null || !Array.isArray(generateParsed)) {
      return degrade('MODEL_UNAVAILABLE', 'hypothesis generation response was not a JSON array.', true, { stage: 'generate' });
    }
    const candidates: HypothesisCandidate[] = [];
    for (const entry of generateParsed) {
      if (candidates.length >= HYPOTHESIS_KEEP_CAP) break;
      if (!isRawHypothesis(entry)) continue;
      candidates.push({
        hypothesis: clip(entry.hypothesis.trim(), HYPOTHESIS_TEXT_CAP),
        falsifier: clip(typeof entry.falsifier === 'string' ? entry.falsifier.trim() : '', FALSIFIER_CAP),
        rationale: clip(typeof entry.rationale === 'string' ? entry.rationale.trim() : '', RATIONALE_CAP),
      });
    }
    if (candidates.length === 0) {
      return degrade('MODEL_UNAVAILABLE', 'hypothesis generation returned no usable hypotheses.', true, { stage: 'generate' });
    }
    for (const candidate of candidates) {
      records.push({
        kind: 'hypothesis',
        index: records.filter((record) => record['kind'] === 'hypothesis').length,
        hypothesis: clip(candidate.hypothesis, 200),
        falsifier: clip(candidate.falsifier, 150),
      });
    }

    const evaluateCost = PROMPT_COST_MODEL.hypothesisEvaluate;
    const evaluateResponse = await completeJson<unknown>({
      messages: promptMessages(hypothesisEvaluatePrompt(question, evidence, candidates)),
      schemaHint: SCHEMA_HINTS.hypothesisEvaluate,
      role: evaluateCost.role,
      maxTokens: evaluateCost.maxTokens,
      temperature: evaluateCost.temperature,
      runId: input.runId ?? null,
    });
    if (!evaluateResponse.ok) {
      return degrade(evaluateResponse.error.code, `hypothesis evaluation failed: ${evaluateResponse.error.message}`, evaluateResponse.error.retryable, { stage: 'evaluate' });
    }
    tokensUsed += evaluateResponse.value.usage.tokensIn + evaluateResponse.value.usage.tokensOut;
    const evaluateParsed = evaluateResponse.value.parsed;
    if (evaluateParsed === null || !Array.isArray(evaluateParsed)) {
      return degrade('MODEL_UNAVAILABLE', 'hypothesis evaluation response was not a JSON array.', true, { stage: 'evaluate' });
    }
    const evaluationsByIndex = new Map<number, { power: number; verdict: 'supported' | 'refuted' | 'unresolved'; contradictions: string[] }>();
    for (const entry of evaluateParsed) {
      if (!isRawEvaluation(entry) || entry.index >= candidates.length) continue;
      const normalized = normalizeEvaluation(entry);
      if (normalized === null) continue;
      evaluationsByIndex.set(entry.index, normalized);
    }
    if (evaluationsByIndex.size === 0) {
      return degrade('MODEL_UNAVAILABLE', 'hypothesis evaluation returned no usable entries.', true, { stage: 'evaluate' });
    }

    const evaluated: EvaluatedHypothesis[] = candidates.map((candidate, index) => {
      const evaluation = evaluationsByIndex.get(index);
      records.push({
        kind: 'evaluation',
        index,
        verdict: evaluation ? evaluation.verdict : 'unresolved',
        explanatoryPower: evaluation ? evaluation.power : 0,
        contradictionCount: evaluation ? evaluation.contradictions.length : 0,
        unevaluated: evaluation === undefined,
      });
      return {
        index,
        hypothesis: candidate.hypothesis,
        falsifier: candidate.falsifier,
        rationale: candidate.rationale,
        explanatoryPower: evaluation ? evaluation.power : 0,
        verdict: evaluation ? evaluation.verdict : 'unresolved',
        contradictions: evaluation ? evaluation.contradictions : [],
      };
    });

    // supported > refuted > unresolved; power desc within each verdict.
    const verdictRank: Readonly<Record<'supported' | 'refuted' | 'unresolved', number>> = { supported: 0, refuted: 1, unresolved: 2 };
    const ranked = [...evaluated].sort(
      (a, b) => verdictRank[a.verdict] - verdictRank[b.verdict] || b.explanatoryPower - a.explanatoryPower || a.index - b.index,
    );
    records.push({ kind: 'ranking', order: ranked.map((entry) => entry.index) });

    const supported = ranked.filter((entry) => entry.verdict === 'supported');
    const refuted = ranked.filter((entry) => entry.verdict === 'refuted');
    const unresolved = ranked.filter((entry) => entry.verdict === 'unresolved');

    let conclusion: string;
    let branch: 'supported' | 'all_refuted' | 'no_support';
    let top: EvaluatedHypothesis;

    if (supported.length > 0) {
      top = supported[0];
      branch = 'supported';
      const synthesis: string[] = [];
      if (refuted.length > 0) {
        const names = refuted.slice(0, SYNTHESIS_REFUTED_LISTED).map((entry) => `"${clip(entry.hypothesis, 80)}"`);
        const more = refuted.length > SYNTHESIS_REFUTED_LISTED ? ` (+${refuted.length - SYNTHESIS_REFUTED_LISTED} more)` : '';
        synthesis.push(`Refuted by the evidence: ${names.join('; ')}${more}.`);
      }
      for (const entry of unresolved.slice(0, SYNTHESIS_UNRESOLVED_LISTED)) {
        const decider = entry.contradictions[0] ?? 'distinguishes it from the leading hypothesis';
        synthesis.push(`Unresolved: "${clip(entry.hypothesis, 80)}" would be decided by evidence that ${clip(decider, 200)}.`);
      }
      if (unresolved.length > SYNTHESIS_UNRESOLVED_LISTED) {
        synthesis.push(`(+${unresolved.length - SYNTHESIS_UNRESOLVED_LISTED} further unresolved hypotheses would need deciding evidence.)`);
      }
      conclusion = synthesis.length > 0 ? `${top.hypothesis} Synthesis: ${synthesis.join(' ')}` : top.hypothesis;
    } else if (unresolved.length === 0) {
      top = refuted[0];
      branch = 'all_refuted';
      const quoted = top.contradictions.slice(0, QUOTED_CONTRADICTIONS).map((item) => `"${clip(item, CONTRADICTION_CAP)}"`);
      const quotedText = quoted.length > 0 ? quoted.join(' ') : '(the evaluator recorded no direct contradiction text)';
      conclusion =
        `All ${evaluated.length} hypotheses were refuted by the evidence. The strongest contradiction (from "${clip(top.hypothesis, 120)}", explanatory power ${top.explanatoryPower}): ${quotedText} ` +
        `What the evidence supports instead remains an open question; the falsifiers on record (${candidates.length} of them) are the fastest path to a new candidate set.`;
    } else {
      top = ranked[0];
      branch = 'no_support';
      const decider = top.contradictions[0] ?? 'distinguishes it from the rival hypotheses';
      const refutedNames = refuted.slice(0, SYNTHESIS_REFUTED_LISTED).map((entry) => `"${clip(entry.hypothesis, 80)}"`);
      conclusion =
        `No hypothesis is decisively supported by the evidence. The leading candidate is "${clip(top.hypothesis, 200)}" (explanatory power ${top.explanatoryPower}); it would be decided by evidence that ${clip(decider, 200)}. ` +
        (refutedNames.length > 0 ? `Refuted outright: ${refutedNames.join('; ')}.` : '');
    }

    const supportedTop = branch === 'supported';
    const confidence = round2(top.explanatoryPower * (supportedTop ? 0.85 : 0.3));
    records.push({ kind: 'outcome', branch, topIndex: top.index, confidence });

    const durationMs = Date.now() - startedAt;
    await persistReasoningTrace({
      strategy: 'hypothesis_search',
      question,
      trace: records,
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
      strategy: 'hypothesis_search',
      trace: records,
      tokensUsed,
      durationMs,
      traceId: 'unpersisted',
    });
  },
};
