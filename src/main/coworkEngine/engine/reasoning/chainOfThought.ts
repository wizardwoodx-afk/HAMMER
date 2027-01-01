// ============================================================================
// DEEP REASONING — chain-of-thought engine
// ----------------------------------------------------------------------------
// The substrate strategy: structured step decomposition with explicit state
// tracking. The engine advances ONE step per LLM call (the prompt forbids
// skipping ahead), appends each thought to the running state, and stops the
// moment a step declares action "conclude".
//
// WHY this file owns the pure engine: other strategies compose it
// (self-consistency samples it per round; critic-refine uses it as the
// round-0 generator), so it sits at the bottom of the dependency graph. Trace
// recording is inert here — the finished trace travels on the outcome.
//
// DEGRADATION CONTRACT (uniform across all strategies): a hard LLM failure
// (transport error, or a response that will not parse into the required shape)
// never throws and never discards work — the partial trace is kept on the
// returned error details. A failed observability write can never fail a
// finished reasoning result; here recording is a no-op by construction.
// ============================================================================

import { completeJson } from './llm';
import {
  domainError,
  err,
  ok,
  persistReasoningTrace,
  type CotSolveInput,
  type CotStep,
  type ErrorCode,
  type ReasoningOutcome,
  type Result,
  type TraceRecord,
} from './types';
import {
  PROMPT_COST_MODEL,
  SCHEMA_HINTS,
  cotStepPrompt,
  promptMessages,
  scVariant,
} from './prompts';

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

const COT_DEFAULT_MAX_STEPS = 8;
const COT_MIN_STEPS = 2;
const COT_MAX_STEPS_CEILING = 16;
/** Sampling temperature for self-consistency variant rounds. */
const SC_VARIANT_TEMPERATURE = 0.7;
const THOUGHT_CAP = 2_000;
const CONCLUSION_CAP = 4_000;
/** Cap on the serialized partial steps embedded in degradation `details`. */
const PARTIAL_STEPS_DETAILS_CAP = 600;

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

/** Serialize the partial chain for error details (compact + capped). */
function partialStepsJson(steps: ReadonlyArray<CotStep>): string {
  const compact = steps.map((step) => ({
    step: step.step,
    thought: clip(step.thought, 200),
    action: step.action,
  }));
  return clip(JSON.stringify(compact), PARTIAL_STEPS_DETAILS_CAP);
}

// ---------------------------------------------------------------------------
// Response narrowing (completeJson returns T | null with T caller-asserted)
// ---------------------------------------------------------------------------

interface RawCotStepShape {
  readonly thought: string;
  readonly action: string;
  readonly conclusion?: unknown;
}

function isRawCotStep(value: unknown): value is RawCotStepShape {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec['thought'] === 'string' && rec['thought'].trim().length > 0 && typeof rec['action'] === 'string';
}

// ---------------------------------------------------------------------------
// The chain-of-thought engine
// ---------------------------------------------------------------------------

export const cot = {
  /**
   * Solve a question by stepwise chain-of-thought.
   *
   * Loop: step n = 1..maxSteps, one completeJson call per step (reasoner,
   * 600-token cap from the cost model). A step with action "conclude" ends
   * the loop with its conclusion. Hitting the ceiling without a conclusion is
   * REASONING_BUDGET_EXHAUSTED; any hard LLM failure degrades with the steps
   * so far preserved in the error details.
   *
   * Confidence: 0.9 - 0.04 * stepsUsed, clamped to [0.5, 0.9] — shorter
   * chains are more direct, but never below 0.5 because the model concluded.
   */
  async solve(input: CotSolveInput): Promise<Result<ReasoningOutcome>> {
    const startedAt = Date.now();
    const question = input.question.trim();
    if (question.length === 0) {
      return err(domainError('INVALID_INPUT', 'cot.solve requires a non-empty question.', { details: { field: 'question' } }));
    }
    const maxSteps = input.maxSteps ?? COT_DEFAULT_MAX_STEPS;
    if (!Number.isInteger(maxSteps) || maxSteps < COT_MIN_STEPS || maxSteps > COT_MAX_STEPS_CEILING) {
      return err(domainError('INVALID_INPUT', `cot.solve maxSteps must be an integer in [${COT_MIN_STEPS}, ${COT_MAX_STEPS_CEILING}] (got ${maxSteps}).`, { details: { field: 'maxSteps', maxSteps } }));
    }
    const variant = input.promptVariant !== undefined ? scVariant(input.promptVariant) : null;
    const cost = PROMPT_COST_MODEL.cotStep;
    const temperature = variant === null ? cost.temperature : SC_VARIANT_TEMPERATURE;

    const steps: CotStep[] = [];
    let tokensUsed = 0;

    const degrade = async (
      code: ErrorCode,
      message: string,
      retryable: boolean,
      extra?: Record<string, string | number | boolean | null>,
    ): Promise<Result<ReasoningOutcome>> => {
      const durationMs = Date.now() - startedAt;
      await persistReasoningTrace({
        strategy: 'chain_of_thought',
        question,
        trace: steps,
        conclusion: '',
        confidence: 0,
        tokensUsed,
        durationMs,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
      });
      const details: Record<string, string | number | boolean | null> = {
        strategy: 'chain_of_thought',
        stepsCompleted: steps.length,
        tokensUsed,
        partialSteps: partialStepsJson(steps),
        ...(extra ?? {}),
      };
      return err(domainError(code, message, { details, retryable }));
    };

    for (let stepNumber = 1; stepNumber <= maxSteps; stepNumber += 1) {
      const prompt = cotStepPrompt(
        question,
        steps.map((step) => step.thought),
        stepNumber,
        variant === null ? undefined : variant.instruction,
      );
      const response = await completeJson<unknown>({
        messages: promptMessages(prompt),
        schemaHint: SCHEMA_HINTS.cotStep,
        role: cost.role,
        maxTokens: cost.maxTokens,
        temperature,
        runId: input.runId ?? null,
      });
      if (!response.ok) {
        return degrade(
          response.error.code,
          `cot step ${stepNumber} failed: ${response.error.message}`,
          response.error.retryable,
          { failedAtStep: stepNumber },
        );
      }
      tokensUsed += response.value.usage.tokensIn + response.value.usage.tokensOut;

      const raw = response.value.parsed;
      if (!isRawCotStep(raw) || (raw.action !== 'continue' && raw.action !== 'conclude')) {
        return degrade(
          'MODEL_UNAVAILABLE',
          `cot step ${stepNumber} response was not parseable as {thought, action, conclusion?} JSON.`,
          true,
          { failedAtStep: stepNumber },
        );
      }

      const thought = clip(raw.thought.trim(), THOUGHT_CAP);
      if (raw.action === 'conclude') {
        const conclusionValue = raw.conclusion;
        if (typeof conclusionValue !== 'string' || conclusionValue.trim().length === 0) {
          return degrade(
            'MODEL_UNAVAILABLE',
            `cot step ${stepNumber} concluded without a usable conclusion string.`,
            true,
            { failedAtStep: stepNumber },
          );
        }
        const conclusion = clip(conclusionValue.trim(), CONCLUSION_CAP);
        steps.push({ step: stepNumber, thought, action: 'conclude', conclusion });
        return finish(conclusion);
      }
      steps.push({ step: stepNumber, thought, action: 'continue', conclusion: null });
    }

    return degrade(
      'REASONING_BUDGET_EXHAUSTED',
      `chain-of-thought hit the ${maxSteps}-step ceiling without concluding; partial chain preserved.`,
      false,
      { maxSteps },
    );

    async function finish(conclusion: string): Promise<Result<ReasoningOutcome>> {
      const stepsUsed = steps.length;
      const confidence = round2(clamp(0.9 - 0.04 * stepsUsed, 0.5, 0.9));
      const durationMs = Date.now() - startedAt;
      await persistReasoningTrace({
        strategy: 'chain_of_thought',
        question,
        trace: steps,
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
        strategy: 'chain_of_thought',
        trace: steps as TraceRecord[],
        tokensUsed,
        durationMs,
        traceId: 'unpersisted',
      });
    }
  },
};
