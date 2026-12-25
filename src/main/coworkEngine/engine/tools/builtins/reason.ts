/**
 * The reasoning-delegation builtin — `llm.reason` (Spec §3.2).
 *
 * "Give the small model a self-contained question (summarize, extract,
 * compare) with explicit inputs, returning only the answer." This is the
 * Cognition-safe alternative to subagents: scoped, read-only, stateless —
 * the main context sees the CONCLUSION, the evidence stays in the run
 * store. Both isolation benefits, none of the parallel-writer risk.
 *
 * The tool goes through the {@link IGateway} port ONLY (modelClass
 * `small`, task `reason`) — the engine never picks a provider or API key;
 * routing, retries, budgets and cache accounting all live in the gateway
 * (Spec §4.1), and `llm.reason` calls are therefore subject to the run's
 * budget exactly like planner calls.
 */

import { z } from "zod";
import type { ModelCallFailure } from "../../shared/gateway";
import type { IGateway } from "../../shared/gateway";
import type { ToolContext, ToolResult, ToolDefinition } from "../../shared/tool";
import { stableStringify } from "../../shared/json";
import { truncateWithMarker } from "../../shared/text";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const LlmReasonArgsSchema = z.object({
  question: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      "ONE self-contained question (max ~2000 chars). Include everything the answer " +
        "needs — the helper sees only `question` + `context`, nothing else from this run.",
    ),
  context: z
    .string()
    .max(6000)
    .optional()
    .describe(
      "Optional evidence block the question refers to (file excerpts, JSON, error logs; " +
        "max ~6000 chars). Quote the exact material — the helper cannot read files.",
    ),
  expectJson: z
    .boolean()
    .default(false)
    .describe(
      "True when the answer must be structured JSON; the result's `answer` then carries " +
        "the parsed JSON value of {answer: …}. Default false (plain text).",
    ),
});
type LlmReasonArgs = z.infer<typeof LlmReasonArgsSchema>;

interface LlmReasonResult {
  /** The helper's answer (plain text, or JSON text when expectJson). */
  answer: string;
  /** Model that served the call (observability). */
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

/** Structured-output schema when expectJson=true: any JSON under `answer`. */
const ReasonJsonSchema = z.object({ answer: z.unknown() });

/** Marker strings that usually mean the question is NOT self-contained. */
const DEICTIC_PATTERNS: RegExp[] = [
  /\b(the (?:above|previous|aforementioned) (?:file|code|output|result|section))\b/i,
  /\b(as (?:mentioned|shown|discussed) (?:above|earlier))\b/i,
  /\b(see (?:above|previous))\b/i,
  /\b(lines? \d+[-– ](?:to |through )?\d+ of (?:the|that) (?:file|code))\b/i,
];

/**
 * Detect references the helper cannot resolve — the helper model sees ONLY
 * `question` + `context`, so phrases like "the file above" produce garbage
 * answers silently. Surfacing a warning keeps the failure visible (the
 * model can rewrite the question instead of trusting a bad answer).
 */
export function findUnresolvedReferences(question: string): string[] {
  const found: string[] = [];
  for (const pattern of DEICTIC_PATTERNS) {
    const m = pattern.exec(question);
    if (m) found.push(m[0]);
  }
  return found;
}

/**
 * Extract a JSON payload from helper text that wrapped it in Markdown fences
 * or prose — a common small-model behavior the gateway's single repair pass
 * does not always catch. Returns `null` when nothing JSON-shaped is found.
 */
export function extractJsonPayload(text: string): unknown | null {
  const trimmed = text.trim();
  const candidates: string[] = [];
  // 1. Fenced block: ```json … ``` (or a bare fence).
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) candidates.push(fenced[1]!.trim());
  // 2. The whole text, when it already looks like JSON.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) candidates.push(trimmed);
  // 3. First object embedded in prose.
  const start = trimmed.indexOf("{");
  if (start >= 0) candidates.push(trimmed.slice(start));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate shape.
    }
  }
  return null;
}

/** System prompt steering the helper model. */
const HELPER_SYSTEM_PROMPT = [
  "You are a focused reasoning helper inside an agent engine.",
  "Answer EXACTLY the question asked, using ONLY the provided context.",
  "If the context is insufficient, say precisely what is missing instead of guessing.",
  "Prefer a direct answer over preamble; cite (context) or (question) when useful.",
].join(" ");

// ---------------------------------------------------------------------------
// Failure mapping
// ---------------------------------------------------------------------------

/** Map a gateway failure to the tool error branch with an actionable hint. */
function gatewayError(failure: ModelCallFailure): ReturnType<typeof toolError> {
  switch (failure.kind) {
    case "budget_exceeded":
      return toolError(
        "budget_exceeded",
        `The run's model budget is exhausted, so this subquestion was not answered: ${failure.message}`,
        { budget: failure.budget },
      );
    case "no_provider":
      return toolError(
        "no_provider",
        `No model is routed for this task (${failure.modelClass}/${failure.task}); ` +
          "configure the routing table before using llm.reason.",
        { modelClass: failure.modelClass, task: failure.task },
      );
    case "provider_error":
      return toolError("provider_error", `The model provider failed: ${failure.message}`, {
        attempts: failure.attempts,
        lastError: failure.lastError,
      });
    case "aborted":
      return toolError("aborted", "The subquestion was cancelled.");
    case "invalid_output":
      return toolError("invalid_output", `The model returned unusable output: ${failure.message}`, {
        raw: failure.raw.slice(0, 400),
      });
    default: {
      // Exhaustiveness guard — a new failure kind must be mapped explicitly.
      const never: never = failure;
      void never;
      return toolError("gateway_failure", "Unknown gateway failure");
    }
  }
}

// ---------------------------------------------------------------------------
// Tool
// ---------------------------------------------------------------------------

/**
 * Build `llm.reason` — delegate a scoped subquestion to the small model.
 * Read-only and low-risk: it consumes budget but touches nothing.
 */
export function createLlmReasonTool(deps: ToolDeps): ToolDefinition<LlmReasonArgs, LlmReasonResult> {
  return defineTool({
    name: "llm.reason",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Delegates ONE scoped subquestion to a smaller helper model and returns only",
      "its answer. Use it to keep heavy reading OUT of your main context: summarize",
      "a long file (pass it as context), extract a field from JSON, compare two",
      "snippets, or sanity-check an approach. The helper sees ONLY `question` +",
      "`context` — no files, no run history — so make the question self-contained.",
      "Use expectJson=true when you need structured output back. Do NOT use it for",
      "questions you can answer from what is already in your context, or for actions",
      "(it cannot run tools). Example:",
      'llm.reason({"question": "Which of these two schemas has stricter validation?", "context": "schemaA: …\\nschemaB: …"})',
    ].join(" "),
    resultDoc:
      "{answer, model, usage: {inputTokens, outputTokens}} — answer is the helper's text (or JSON text when expectJson); usage is reported for budget awareness",
    riskLevel: "low",
    readOnly: true,
    schema: LlmReasonArgsSchema,
    execute: async (args: LlmReasonArgs, ctx: ToolContext): Promise<ToolResult<LlmReasonResult>> => {
      const gateway: IGateway | undefined = deps.gateway;
      if (!gateway) {
        return toolError(
          "gateway_unavailable",
          "No model gateway is wired in this deployment, so llm.reason cannot run. " +
            "Answer from the context you already have and note the limitation.",
        );
      }

      // ACI guardrail: warn (not fail) when the question references material
      // the helper cannot see — a silent bad answer is worse than a retry.
      const unresolved = findUnresolvedReferences(args.question);
      // Context is clipped (schema max 6000) with an explicit marker so the
      // helper knows when it is seeing a slice, not the whole evidence.
      const contextBlock =
        args.context === undefined || args.context.trim() === ""
          ? ""
          : `Context:\n${truncateWithMarker(args.context, 6000, "llm.reason context").text}\n\n`;

      const userContent = `${contextBlock}Question: ${args.question}`;

      const response = await gateway.call({
        modelClass: "small",
        task: "reason",
        messages: [
          { role: "system", content: HELPER_SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
        schema: args.expectJson ? ReasonJsonSchema : undefined,
        maxTokens: 1200,
        temperature: 0,
        signal: ctx.signal,
        note: "llm.reason — scoped subquestion delegation (Spec §3.2)",
        // WHY: charging the run's budget (not the global scope) keeps the
        // per-run spend guard meaningful for delegated subquestions; the
        // runtime's dispatcher routes this to the live run's scoped gateway.
        runId: ctx.runId,
      });

      if (!response.ok) {
        // Special case: invalid structured output still contains usable text —
        // try fence/prose extraction before giving the raw bytes back.
        if (response.failure.kind === "invalid_output" && args.expectJson) {
          const extracted = extractJsonPayload(response.failure.raw);
          return toolOk({
            answer: extracted === null ? response.failure.raw.slice(0, 4000) : stableStringify(extracted),
            model: "(unparsed)",
            usage: { inputTokens: 0, outputTokens: 0 },
          });
        }
        return gatewayError(response.failure);
      }

      let answer: string;
      if (args.expectJson) {
        const parsed = ReasonJsonSchema.safeParse(response.response.output);
        if (parsed.success) {
          answer =
            typeof parsed.data.answer === "string"
              ? parsed.data.answer
              : stableStringify(parsed.data.answer);
        } else if (typeof response.response.output === "string") {
          // Gateway passed a string through: extract fenced/embedded JSON.
          const extracted = extractJsonPayload(response.response.output);
          answer = extracted === null ? response.response.output : stableStringify(extracted);
        } else {
          answer = stableStringify(response.response.output);
        }
      } else {
        answer = response.response.text.trim();
      }

      return toolOk(
        {
          answer,
          model: response.response.model,
          usage: {
            inputTokens: response.response.usage.inputTokens,
            outputTokens: response.response.usage.outputTokens,
          },
        },
        {
          durationMs: response.response.durationMs,
          inputTokens: response.response.usage.inputTokens,
          outputTokens: response.response.usage.outputTokens,
          ...(unresolved.length > 0
            ? { questionNotSelfContained: true, unresolvedReferences: unresolved }
            : {}),
        },
      );
    },
  });
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the `llm.*` reasoning family (currently one tool). */
export function createReasonTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createLlmReasonTool(deps)];
}
