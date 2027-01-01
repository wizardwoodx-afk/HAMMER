// ============================================================================
// DEEP REASONING — critic-refine engine (generator, critic, targeted revision)
// ----------------------------------------------------------------------------
// Round 0 generates the draft with the chain-of-thought engine (composition,
// not duplication: the cot engine already owns stepwise generation and its
// own trace). Rounds 1..maxRounds then loop:
//
//   critique (reasoner, severity-tagged issues) -> accept or refine
//     * no blockers and no majors: ACCEPT — a draft that survives critique
//       with rounds to spare is the strong case, hence confidence
//       0.85 + 0.03 * remainingRounds (clamped to 0.95).
//     * otherwise: refine (reasoner, plain-text revision at the 900-token
//       cost guard) and critique the revision next round.
//
// The last round never refines: a revision produced after the final critique
// would be UNVERIFIED — strictly worse than returning the critiqued draft with
// its issues on the record. Falling out of the loop with unresolved blockers
// or majors yields a deliberate ok result at confidence 0.4: the answer
// exists, the caller should simply treat it as un-hardened. The note of
// unresolved issues rides the trace.
// ============================================================================

import { complete, completeJson } from './llm';
import { cot } from './chainOfThought';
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
  criticPrompt,
  promptMessages,
  refinePrompt,
} from './prompts';
import type { CriticIssue } from './prompts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface CriticRefineSolveInput {
  readonly question: string;
  readonly workspaceId?: string;
  readonly runId?: string;
  /** Refinement rounds; default 3, validated to an integer in [1, 5]. */
  readonly maxRounds?: number;
}

/** One critique round as recorded in the trace. */
export type CriticRoundRecord = {
  kind: 'critique';
  round: number;
  blockers: number;
  majors: number;
  minors: number;
  refined: boolean;
};

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

const DEFAULT_MAX_ROUNDS = 3;
const ROUNDS_BOUNDS: Readonly<[number, number]> = [1, 5];
const DRAFT_CAP = 4_000;
const ISSUE_CAP = 500;
const ACCEPT_BASE = 0.85;
const ACCEPT_BONUS_PER_ROUND = 0.03;
const ACCEPT_CONFIDENCE_CEILING = 0.95;
/** Confidence for a draft that never cleared critique. */
const UNRESOLVED_CONFIDENCE = 0.4;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

// ---------------------------------------------------------------------------
// Response narrowing
// ---------------------------------------------------------------------------

function isRawIssue(value: unknown): value is { issue: string; severity: string; suggestion: string } {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec['issue'] === 'string' &&
    rec['issue'].trim().length > 0 &&
    typeof rec['severity'] === 'string' &&
    typeof rec['suggestion'] === 'string'
  );
}

/** Narrow + normalize the critic payload; malformed entries are dropped. */
function normalizeIssues(parsed: unknown): { issues: CriticIssue[]; malformed: number } {
  if (parsed === null || !Array.isArray(parsed)) return { issues: [], malformed: 0 };
  const issues: CriticIssue[] = [];
  let malformed = 0;
  for (const entry of parsed) {
    if (!isRawIssue(entry)) {
      malformed += 1;
      continue;
    }
    if (entry.severity !== 'blocker' && entry.severity !== 'major' && entry.severity !== 'minor') {
      malformed += 1;
      continue;
    }
    issues.push({
      issue: clip(entry.issue.trim(), ISSUE_CAP),
      severity: entry.severity,
      suggestion: clip(entry.suggestion.trim(), ISSUE_CAP),
    });
  }
  return { issues, malformed };
}

// ---------------------------------------------------------------------------
// The critic-refine engine
// ---------------------------------------------------------------------------

export const criticRefine = {
  /**
   * Solve by generating a chain-of-thought draft, then criticizing and
   * refining it until it clears critique or the rounds run out.
   */
  async solve(input: CriticRefineSolveInput): Promise<Result<ReasoningOutcome>> {
    const startedAt = Date.now();
    const question = input.question.trim();
    if (question.length === 0) {
      return err(domainError('INVALID_INPUT', 'criticRefine.solve requires a non-empty question.', { details: { field: 'question' } }));
    }
    const maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
    if (!Number.isInteger(maxRounds) || maxRounds < ROUNDS_BOUNDS[0] || maxRounds > ROUNDS_BOUNDS[1]) {
      return err(domainError('INVALID_INPUT', `criticRefine.solve maxRounds must be an integer in [${ROUNDS_BOUNDS[0]}, ${ROUNDS_BOUNDS[1]}] (got ${maxRounds}).`, { details: { field: 'maxRounds', maxRounds } }));
    }

    const criticCost = PROMPT_COST_MODEL.critic;
    const refineCost = PROMPT_COST_MODEL.refine;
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
        strategy: 'critic_refine',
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
        strategy: 'critic_refine',
        tokensUsed,
        ...(extra ?? {}),
      };
      return err(domainError(code, message, { details, retryable }));
    };

    const draft = await cot.solve({
      question,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
    });
    if (!draft.ok) {
      records.push({ kind: 'draft', source: 'chain_of_thought', ok: false, code: draft.error.code });
      const spent = draft.error.details?.['tokensUsed'];
      if (typeof spent === 'number') tokensUsed += spent;
      return degrade(
        draft.error.code,
        `critic-refine draft stage failed: ${draft.error.message}`,
        draft.error.retryable,
        { stage: 'draft' },
      );
    }
    tokensUsed += draft.value.tokensUsed;
    let currentDraft = clip(draft.value.conclusion.trim(), DRAFT_CAP);
    records.push({
      kind: 'draft',
      source: 'chain_of_thought',
      ok: true,
      steps: draft.value.trace.length,
      tokens: draft.value.tokensUsed,
      cotTraceId: draft.value.traceId,
    });

    for (let round = 1; round <= maxRounds; round += 1) {
      const response = await completeJson<unknown>({
        messages: promptMessages(criticPrompt(question, currentDraft)),
        schemaHint: SCHEMA_HINTS.critic,
        role: criticCost.role,
        maxTokens: criticCost.maxTokens,
        temperature: criticCost.temperature,
        runId: input.runId ?? null,
      });
      if (!response.ok) {
        return degrade(response.error.code, `critique round ${round} failed: ${response.error.message}`, response.error.retryable, { stage: 'critique', round });
      }
      tokensUsed += response.value.usage.tokensIn + response.value.usage.tokensOut;

      const { issues, malformed } = normalizeIssues(response.value.parsed);
      if (response.value.parsed === null || !Array.isArray(response.value.parsed)) {
        return degrade('MODEL_UNAVAILABLE', `critique round ${round} response was not a JSON array of issues.`, true, { stage: 'critique', round });
      }

      const blockers = issues.filter((issue) => issue.severity === 'blocker');
      const majors = issues.filter((issue) => issue.severity === 'major');
      const minors = issues.filter((issue) => issue.severity === 'minor');

      if (blockers.length === 0 && majors.length === 0) {
        records.push({
          kind: 'critique',
          round,
          blockers: 0,
          majors: 0,
          minors: minors.length,
          malformed,
          refined: false,
          accepted: true,
        });
        records.push({ kind: 'outcome', accepted: true, unresolvedBlockers: 0, unresolvedMajors: 0 });
        const remaining = maxRounds - round;
        return finish(currentDraft, round2(clamp(ACCEPT_BASE + ACCEPT_BONUS_PER_ROUND * remaining, 0.5, ACCEPT_CONFIDENCE_CEILING)));
      }

      if (round === maxRounds) {
        records.push({
          kind: 'critique',
          round,
          blockers: blockers.length,
          majors: majors.length,
          minors: minors.length,
          malformed,
          refined: false,
          accepted: false,
        });
        break;
      }

      const refineResponse = await complete({
        messages: promptMessages(refinePrompt(question, currentDraft, [...blockers, ...majors])),
        role: refineCost.role,
        maxTokens: refineCost.maxTokens,
        temperature: refineCost.temperature,
        runId: input.runId ?? null,
      });
      if (!refineResponse.ok) {
        return degrade(refineResponse.error.code, `refine round ${round} failed: ${refineResponse.error.message}`, refineResponse.error.retryable, { stage: 'refine', round });
      }
      tokensUsed += refineResponse.value.usage.tokensIn + refineResponse.value.usage.tokensOut;
      const revised = refineResponse.value.content.trim();
      if (revised.length === 0) {
        return degrade('MODEL_UNAVAILABLE', `refine round ${round} returned an empty revision.`, true, { stage: 'refine', round });
      }
      currentDraft = clip(revised, DRAFT_CAP);
      records.push({
        kind: 'critique',
        round,
        blockers: blockers.length,
        majors: majors.length,
        minors: minors.length,
        malformed,
        refined: true,
        accepted: false,
      });
    }

    const lastCritique = [...records].reverse().find((record) => record['kind'] === 'critique');
    const unresolvedBlockers = typeof lastCritique?.['blockers'] === 'number' ? lastCritique['blockers'] : 0;
    const unresolvedMajors = typeof lastCritique?.['majors'] === 'number' ? lastCritique['majors'] : 0;
    records.push({
      kind: 'outcome',
      accepted: false,
      unresolvedBlockers,
      unresolvedMajors,
      note: `draft never cleared critique: ${unresolvedBlockers} blocker(s), ${unresolvedMajors} major(s) unresolved after ${maxRounds} round(s)`,
    });
    return finish(currentDraft, UNRESOLVED_CONFIDENCE);

    async function finish(conclusion: string, confidence: number): Promise<Result<ReasoningOutcome>> {
      const durationMs = Date.now() - startedAt;
      await persistReasoningTrace({
        strategy: 'critic_refine',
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
        strategy: 'critic_refine',
        trace: records,
        tokensUsed,
        durationMs,
        traceId: 'unpersisted',
      });
    }
  },
};
