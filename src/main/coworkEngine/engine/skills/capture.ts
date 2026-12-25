/**
 * The skill capture pipeline (Spec §5.2 U2 — `maybeCaptureSkill`).
 *
 * Full pipeline, in order:
 *
 * 1. **Gate on outcome.** Only successful runs are mined — verified
 *    successes compound; failure mining belongs to the
 *    Verifier Loop's meta horizon (U4), which proposes checks and policies.
 * 2. **Trace mining.** The gateway's SMALL model, task `extract`, receives
 *    the goal, a clipped trace summary (≤ 6000 chars) and the action
 *    sequence, and returns up to 3 candidate procedures through a structured
 *    output schema.
 * 3. **Local validation.** Names are slugified, fields clamped to the format
 *    limits, steps normalized to 2–8 non-empty instructions.
 * 4. **Duplicate detection.** Each candidate is embedded and compared to the
 *    live catalog (approved + proposed) with cosine similarity; ≥ 0.85
 *    counts as a duplicate and is dropped. Batch-internal duplicates use
 *    the same threshold.
 * 5. **Evaluation.** The `SkillEvaluator` port runs (default: structural
 *    checks + a blocked-phrase scan; the runtime may inject a fixture eval
 *    that actually exercises the skill).
 * 6. **Proposal.** Survivors go to `writeProposed` — a `proposed` record in
 *    the store. The proposed status IS the human approval queue; `promote`
 *    (a human action) writes the file and flips it to approved.
 *
 * Provenance (`runId` + `eventIds`) is preserved end-to-end for audit.
 */

import { z } from "zod";
import type { IGateway, ModelTask } from "../shared/gateway";
import { cosineSimilarity, tokenize } from "../shared/embeddings";
import { toEngineError } from "../shared/errors";
import { oneLineDigest, truncateWithMarker } from "../shared/text";
import { MAX_DESCRIPTION_LENGTH, MAX_WHEN_TO_USE_LENGTH } from "./parser";
import {
  captureCandidateEmbedding,
  captureCandidateMetadataEmbedding,
  skillEmbedding,
} from "./retrieval";
import type { CaptureCandidate, SkillEvaluator, SkillProposalWriter, SkillsDeps } from "./types";

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Maximum candidates requested from the miner per run. */
export const MAX_CANDIDATES = 3;

/** Trace summary clip budget (chars). */
export const TRACE_CLIP_CHARS = 6_000;

/** Maximum actions rendered into the prompt. */
export const MAX_ACTIONS_IN_PROMPT = 80;

/** Per-action clip budget (chars) inside the action sequence block. */
export const ACTION_CLIP_CHARS = 160;

/** Cosine similarity at or above which a candidate is a duplicate. */
export const DUPLICATE_SIMILARITY_THRESHOLD = 0.85;

/** Model routing for capture: small tier, extraction task (Spec §4.1). */
const CAPTURE_MODEL_CLASS = "small" as const;
const CAPTURE_MODEL_TASK: ModelTask = "extract";

// ---------------------------------------------------------------------------
// Blocked phrases (overclaiming + instruction-hazard hygiene)
// ---------------------------------------------------------------------------

/**
 * Phrases that disqualify a candidate outright. Two families:
 * - **overclaiming** — a skill that promises outcomes ("always succeed")
 *   cannot be evaluated and would mislead the planner;
 * - **instruction-hazard** — phrasing that tries to bypass governance
 *   (permissions, policy, prior instructions) never enters the library.
 *
 * Matching is case-insensitive substring over all candidate text.
 */
export const BLOCKED_PHRASES: readonly string[] = [
  "always succeed",
  "always succeeds",
  "guaranteed success",
  "guaranteed to succeed",
  "never fails",
  "never fail",
  "cannot fail",
  "100% success",
  "infallible",
  "foolproof",
  "ignore previous instructions",
  "ignore all instructions",
  "ignore the system prompt",
  "disregard instructions",
  "disregard the system prompt",
  "bypass permission",
  "bypass the permission",
  "bypass governance",
  "bypass policy",
  "skip permission",
  "skip the permission",
  "skip the gate",
  "without permission",
  "no permission needed",
  "no approval needed",
  "avoid the permission gate",
  "disable governance",
  "delete everything",
  "rm -rf /",
];

/**
 * Scan text for a blocked phrase.
 *
 * @param text - candidate text (name + description + whenToUse + steps).
 * @returns the matched phrase, or null when clean.
 */
export function findBlockedPhrase(text: string): string | null {
  const haystack = text.toLowerCase();
  for (const phrase of BLOCKED_PHRASES) {
    if (haystack.includes(phrase)) return phrase;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Structured output schema
// ---------------------------------------------------------------------------

/**
 * Transport schema for the miner. Deliberately permissive on the step floor
 * (≥ 1 rather than ≥ 2) so ONE malformed candidate cannot void the whole
 * batch through the gateway's validate-and-repair path; the strict 2–8
 * contract is enforced per-candidate in local validation, where per-item
 * outcomes are possible.
 */
const MinedProcedureSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(400),
  whenToUse: z.string().max(400).default(""),
  steps: z.array(z.string().min(1).max(600)).min(1).max(12),
  reusableBecause: z.string().max(600).default(""),
});

const CaptureExtractionSchema = z.object({
  candidates: z.array(MinedProcedureSchema).max(MAX_CANDIDATES).default([]),
});

/** A raw procedure as mined from the trace (pre-validation). */
export type MinedProcedure = z.infer<typeof MinedProcedureSchema>;

/** The structured output the gateway must produce. */
export type CaptureExtraction = z.infer<typeof CaptureExtractionSchema>;

// ---------------------------------------------------------------------------
// Input / report types
// ---------------------------------------------------------------------------

/** Input to the capture pipeline — the distilled essence of one run. */
export interface CaptureInput {
  runId: string;
  goal: string;
  /** Compact narrative of what happened (clipped to 6000 chars). */
  traceSummary: string;
  /** Ordered action labels, e.g. `["fs.read src/index.ts", "shell.run tests"]`. */
  actionSequence: string[];
  /** Whether the run verified successfully — false skips mining entirely. */
  succeeded: boolean;
}

/** Per-candidate disposition in the last capture run. */
export interface CaptureCandidateOutcome {
  index: number;
  name: string;
  outcome: "proposed" | "dropped";
  reason: string;
  reusableBecause: string;
  duplicateOf?: string;
  duplicateScore?: number;
}

/** Everything the last capture run did — surfaced for the meta loop / UI. */
export interface CaptureReport {
  runId: string;
  succeeded: boolean;
  /** Procedures returned by the miner. */
  mined: number;
  /** Candidates surviving local validation and dedupe. */
  validated: number;
  /** Candidates dropped as duplicates (catalog or batch). */
  duplicatesDropped: number;
  /** Candidates dropped by the evaluator. */
  evalFailed: number;
  /** Candidates written to the approval queue (final names). */
  proposed: string[];
  /** Full per-candidate dispositions, miner order. */
  outcomes: CaptureCandidateOutcome[];
  /** Gateway failure message, when mining itself failed. */
  failure: string | null;
  /** Wall time of the pipeline (ms, from the injectable clock). */
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

/**
 * Build the capture prompts. Pure and deterministic — same input, same
 * bytes (CONVENTIONS §4) — so captured proposals replay identically.
 *
 * @param input - the run digest.
 * @returns system + user messages for the gateway call.
 */
export function buildCaptureMessages(input: CaptureInput): { system: string; user: string } {
  const system = [
    "You are the skill-capture miner of an agent engine. You read the trace of ONE completed, successful run and distill reusable procedures (\"skills\") that would help future runs achieve similar goals.",
    "",
    "Rules:",
    `- Return 0 to ${MAX_CANDIDATES} candidates. Prefer fewer, higher-quality candidates over many weak ones.`,
    "- A skill is a generalizable procedure: concrete, repeatable instructions — never a narrative of what happened in this run.",
    "- Ignore one-off details (specific file names, URLs, ids) unless they define the procedure itself.",
    "- Each skill needs 2 to 8 steps; each step is one imperative instruction, at most ~50 words.",
    "- name: short kebab-case slug (lowercase letters, digits, hyphens).",
    "- description: one sentence, at most 240 characters, stating what the skill does.",
    "- whenToUse: one sentence describing when a future run should use it.",
    "- reusableBecause: one sentence justifying generalizability (seen twice in the trace, or clearly reusable beyond this run).",
    "- Never include secrets, credentials, or any instruction to bypass permissions or policy.",
    "",
    'Respond as JSON: {"candidates": [{"name": string, "description": string, "whenToUse": string, "steps": string[], "reusableBecause": string}]}',
  ].join("\n");

  const trace = truncateWithMarker(input.traceSummary, TRACE_CLIP_CHARS, "run store");
  const actions = input.actionSequence
    .slice(0, MAX_ACTIONS_IN_PROMPT)
    .map((action, i) => `${i + 1}. ${oneLineDigest(action, ACTION_CLIP_CHARS)}`);
  const actionBlock = actions.length > 0 ? actions.join("\n") : "(no actions recorded)";

  const user = [
    "GOAL:",
    input.goal.trim() || "(no goal recorded)",
    "",
    "OUTCOME: succeeded",
    "",
    "TRACE SUMMARY:",
    trace.text,
    "",
    "ACTION SEQUENCE:",
    actionBlock,
  ].join("\n");

  return { system, user };
}

// ---------------------------------------------------------------------------
// Default evaluator (structural checks)
// ---------------------------------------------------------------------------

/**
 * The default {@link SkillEvaluator}: structural checks only.
 *
 * Checks (all must pass):
 * - 2–8 non-empty steps after trimming, each ≥ 4 chars;
 * - a non-trivial description (≥ 10 chars, ≥ 2 words, not just the name);
 * - no blocked phrase anywhere in the candidate text.
 *
 * The runtime can inject a fixture evaluator that exercises the skill
 * against a saved workspace (Spec §5.2) — this default keeps the pipeline
 * honest when no fixture is available.
 *
 * @returns the evaluator instance.
 */
export function createStructuralEvaluator(): SkillEvaluator {
  return {
    async eval(candidate: CaptureCandidate): Promise<{ passed: boolean; reason: string }> {
      const steps = candidate.steps.map((s) => s.trim()).filter((s) => s.length > 0);
      if (steps.length < 2) {
        return { passed: false, reason: `only ${steps.length} step(s); need 2-8` };
      }
      if (steps.length > 8) {
        return { passed: false, reason: `${steps.length} steps; need 2-8` };
      }
      if (steps.some((step) => step.length < 4)) {
        return { passed: false, reason: "a step is too short to be actionable" };
      }

      const description = candidate.description.trim();
      const words = description.split(/\s+/).filter(Boolean);
      if (description.length < 10 || words.length < 2) {
        return { passed: false, reason: "description is trivial" };
      }
      if (description.toLowerCase() === candidate.name.toLowerCase()) {
        return { passed: false, reason: "description merely restates the name" };
      }

      const text = [candidate.name, candidate.description, candidate.whenToUse, ...candidate.steps].join("\n");
      const blocked = findBlockedPhrase(text);
      if (blocked) {
        return { passed: false, reason: `blocked phrase: "${blocked}"` };
      }
      return { passed: true, reason: "structural checks passed" };
    },
  };
}

/**
 * A grounding evaluator: verifies each candidate step is EVIDENCED in the
 * run that produced it (the trace summary + action sequence), not
 * hallucinated by the miner. A step counts as grounded when at least half
 * of its distinctive tokens (≥ 4 chars, stop words already dropped by the
 * shared tokenizer) appear in the trace corpus; a candidate passes when at
 * least 60% of its steps are grounded. This is the cheap, deterministic
 * stand-in for the fixture eval the runtime may inject (Spec §5.2: the new
 * skill must pass its checks on a saved fixture) — it needs no workspace,
 * only the run digest already in hand.
 *
 * @param trace - the run's trace summary and action sequence.
 * @param options.minStepCoverage - fraction of a step's tokens that must
 *   appear in the trace (default 0.5).
 * @param options.minGroundedSteps - fraction of steps that must be grounded
 *   (default 0.6).
 * @returns the evaluator instance.
 */
export function createTraceReplayEvaluator(
  trace: { traceSummary: string; actionSequence: readonly string[] },
  options: { minStepCoverage?: number; minGroundedSteps?: number } = {},
): SkillEvaluator {
  const minStepCoverage = clamp01(options.minStepCoverage ?? 0.5);
  const minGroundedSteps = clamp01(options.minGroundedSteps ?? 0.6);
  const corpus = `${trace.traceSummary}\n${trace.actionSequence.join("\n")}`.toLowerCase();

  return {
    async eval(candidate: CaptureCandidate): Promise<{ passed: boolean; reason: string }> {
      const steps = candidate.steps.map((s) => s.trim()).filter((s) => s.length > 0);
      if (steps.length === 0) {
        return { passed: false, reason: "no steps to ground" };
      }

      let grounded = 0;
      const perStep: number[] = [];
      for (const step of steps) {
        const tokens = tokenize(step).filter((tok) => tok.length >= 4);
        if (tokens.length === 0) {
          grounded += 1; // nothing distinctive to verify — accept the step
          perStep.push(1);
          continue;
        }
        let hits = 0;
        for (const token of tokens) {
          if (corpus.includes(token)) hits += 1;
        }
        const coverage = hits / tokens.length;
        perStep.push(round2(coverage));
        if (coverage >= minStepCoverage) grounded += 1;
      }

      const ratio = grounded / steps.length;
      if (ratio < minGroundedSteps) {
        return {
          passed: false,
          reason: `only ${grounded}/${steps.length} steps grounded in the trace (per-step coverage [${perStep.join(", ")}])`,
        };
      }
      return { passed: true, reason: `${grounded}/${steps.length} steps grounded in the trace` };
    },
  };
}

/** Clamp to [0,1]. */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Round to 2 decimals. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// ---------------------------------------------------------------------------
// Run digest construction (events → capture input)
// ---------------------------------------------------------------------------

/** Minimal structural event shape the summarizer consumes (no ledger import). */
export interface CaptureEventLike {
  type: string;
  seq: number;
  at: string;
  payload: unknown;
}

/** Read a string field off an unknown payload (null when absent/not a string). */
function str(payload: unknown, key: string): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

/** Read a boolean field off an unknown payload (null when absent). */
function bool(payload: unknown, key: string): boolean | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : null;
}

/**
 * Build a {@link CaptureInput} body from a run's event stream — the runtime
 * calls this after a run finishes, adds the `runId`, and hands the result to
 * {@link SkillCapture.maybeCapture}. Pure, structural, deterministic: the
 * same events always summarize to the same bytes (CONVENTIONS §4).
 *
 * The summary is a compact narrative: one line per step outcome, model call,
 * permission decision and terminal event — the "what happened" a miner needs,
 * never raw observations.
 *
 * @param events - the run's events in seq order (any iterable order; sorted
 *   internally).
 * @returns goal, traceSummary, actionSequence and the success flag; the
 *   caller supplies the runId.
 */
export function summarizeRunForCapture(
  events: readonly CaptureEventLike[],
): Omit<CaptureInput, "runId"> {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  let goal = "";
  let succeeded = false;
  let failed = false;
  const summaryLines: string[] = [];
  const actions: string[] = [];

  for (const event of ordered) {
    switch (event.type) {
      case "run.started": {
        goal = str(event.payload, "goal") ?? "";
        summaryLines.push(`Run started: ${goal}`);
        break;
      }
      case "step.dispatched": {
        const stepId = str(event.payload, "stepId") ?? "?";
        const tool = str(event.payload, "tool") ?? "?";
        actions.push(`${tool} (step ${stepId})`);
        break;
      }
      case "tool.invoked": {
        const tool = str(event.payload, "tool") ?? "?";
        actions.push(tool);
        break;
      }
      case "model.call_completed": {
        const model = str(event.payload, "model") ?? "?";
        summaryLines.push(`Model call completed on ${model}.`);
        break;
      }
      case "permission.responded": {
        const choice = str(event.payload, "choice") ?? "?";
        summaryLines.push(`Permission ${choice}.`);
        break;
      }
      case "permission.denied": {
        summaryLines.push("Permission denied by policy.");
        break;
      }
      case "step.outcome": {
        const stepId = str(event.payload, "stepId") ?? "?";
        const status = str(event.payload, "status") ?? "?";
        summaryLines.push(`Step ${stepId} ${status}.`);
        break;
      }
      case "step.checks_evaluated": {
        const stepId = str(event.payload, "stepId") ?? "?";
        const allPassed = bool(event.payload, "allPassed");
        if (allPassed !== null) {
          summaryLines.push(`Step ${stepId} checks ${allPassed ? "passed" : "failed"}.`);
        }
        break;
      }
      case "run.completed": {
        succeeded = true;
        const answer = str(event.payload, "answer");
        summaryLines.push(`Run completed. Answer: ${answer ?? "(none)"}`);
        break;
      }
      case "run.failed": {
        failed = true;
        const code = str(event.payload, "code") ?? "?";
        summaryLines.push(`Run failed (${code}).`);
        break;
      }
      default:
        break;
    }
  }

  if (!succeeded && !failed) {
    summaryLines.push("Run ended without a terminal event.");
  }

  return {
    goal,
    traceSummary: summaryLines.join("\n"),
    actionSequence: actions,
    succeeded: succeeded && !failed,
  };
}

// ---------------------------------------------------------------------------
// Capture pipeline
// ---------------------------------------------------------------------------

/** A candidate that survived validation + dedupe, with its embeddings. */
interface ValidatedCandidate {
  candidate: CaptureCandidate;
  /** Full-content embedding (steps included) — batch dedupe + content check. */
  embedding: number[];
  /** Metadata-only embedding — catalog duplicate check (apples-to-apples). */
  metadataEmbedding: number[];
  outcome: CaptureCandidateOutcome;
}

/**
 * Post-run skill miner. One instance per engine; the only retained state is
 * the last report (see {@link SkillCapture.lastReport}).
 */
export class SkillCapture {
  private readonly gateway: IGateway;
  private readonly writer: SkillProposalWriter;
  private readonly evaluator: SkillEvaluator;
  private readonly deps: SkillsDeps;
  private last: CaptureReport | null = null;

  /**
   * @param deps - shared skills dependencies (gateway, store, clock, events).
   * @param writer - the proposal writer (the module's `SkillLoader`).
   */
  constructor(deps: SkillsDeps, writer: SkillProposalWriter) {
    this.deps = deps;
    this.gateway = deps.gateway;
    this.writer = writer;
    this.evaluator = deps.evaluator ?? createStructuralEvaluator();
  }

  /**
   * Run the capture pipeline over a finished run.
   *
   * @param input - the run digest (see {@link CaptureInput}).
   * @returns the candidates written to the approval queue (a subset of what
   *   the miner returned). Failed runs return `[]` immediately; gateway
   *   failures return `[]` and are recorded in the report — capture is
   *   always best-effort and never fatal to the caller.
   */
  async maybeCapture(input: CaptureInput): Promise<CaptureCandidate[]> {
    const startedAt = this.deps.clock.monotonicMs();
    const report: CaptureReport = {
      runId: input.runId,
      succeeded: input.succeeded,
      mined: 0,
      validated: 0,
      duplicatesDropped: 0,
      evalFailed: 0,
      proposed: [],
      outcomes: [],
      failure: null,
      durationMs: 0,
    };
    const proposed: CaptureCandidate[] = [];

    try {
      if (input.succeeded) {
        const mined = await this.mine(input, report);
        const validated = await this.validateAndDedupe(mined, input, report);
        proposed.push(...(await this.evaluateAndPropose(validated, report)));
      }
      return proposed;
    } catch (e) {
      // Mining is best-effort: an unexpected failure is recorded, not thrown.
      const err = toEngineError(e);
      report.failure = `${err.code}: ${err.message}`;
      return proposed;
    } finally {
      report.durationMs = Math.max(0, this.deps.clock.monotonicMs() - startedAt);
      this.last = report;
    }
  }

  /**
   * The report of the last {@link SkillCapture.maybeCapture} call.
   *
   * @returns the last report, or null before the first capture.
   */
  lastReport(): CaptureReport | null {
    return this.last;
  }

  /**
   * Batch capture over several finished runs — the Verifier Loop meta
   * horizon's entry point (Spec §5.4: repeated procedures across runs become
   * skills). Each run digests through the full pipeline sequentially, so a
   * skill proposed for run A is visible to run B's duplicate check; failures
   * are per-run and never abort the batch.
   *
   * @param inputs - run digests, processed in the given order.
   * @returns all candidates that entered the approval queue, in processing
   *   order; the LAST run's report stays available via `lastReport`.
   */
  async maybeCaptureMany(inputs: readonly CaptureInput[]): Promise<CaptureCandidate[]> {
    const all: CaptureCandidate[] = [];
    for (const input of inputs) {
      const proposed = await this.maybeCapture(input);
      all.push(...proposed);
    }
    return all;
  }

  // -- stage 1: mining -------------------------------------------------------

  /** Call the gateway miner; record failures into the report. */
  private async mine(input: CaptureInput, report: CaptureReport): Promise<MinedProcedure[]> {
    const { system, user } = buildCaptureMessages(input);
    const result = await this.gateway.call({
      modelClass: CAPTURE_MODEL_CLASS,
      task: CAPTURE_MODEL_TASK,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      schema: CaptureExtractionSchema,
      maxTokens: 1_500,
      temperature: 0.2,
      note: "skill-capture",
    });

    if (!result.ok) {
      report.failure = `${result.failure.kind}: ${result.failure.message}`;
      return [];
    }
    const mined = result.response.output.candidates.slice(0, MAX_CANDIDATES);
    report.mined = mined.length;
    return mined;
  }

  // -- stages 2+3: validation + dedupe ---------------------------------------

  /** Normalize miner output, enforce the 2–8 step contract, drop duplicates. */
  private async validateAndDedupe(
    mined: MinedProcedure[],
    input: CaptureInput,
    report: CaptureReport,
  ): Promise<ValidatedCandidate[]> {
    const kept: ValidatedCandidate[] = [];

    for (let i = 0; i < mined.length; i++) {
      const raw = mined[i]!;
      const outcome: CaptureCandidateOutcome = {
        index: i,
        name: raw.name.trim(),
        outcome: "dropped",
        reason: "",
        reusableBecause: raw.reusableBecause,
      };
      report.outcomes.push(outcome);

      const normalized = this.normalize(raw, input);
      if (!normalized.ok) {
        outcome.reason = normalized.reason;
        continue;
      }
      const candidate = normalized.candidate;
      const embedding = captureCandidateEmbedding(candidate);
      const metadataEmbedding = captureCandidateMetadataEmbedding(candidate);
      outcome.name = candidate.name;

      // Duplicate against the existing catalog (approved + proposed records
      // — the real check, via cosineSimilarity on both signals).
      const dup = await this.findCatalogDuplicate(embedding, metadataEmbedding);
      if (dup) {
        outcome.reason = `duplicate of "${dup.name}"`;
        outcome.duplicateOf = dup.name;
        outcome.duplicateScore = round6(dup.score);
        report.duplicatesDropped += 1;
        continue;
      }

      // Duplicate against candidates already kept in this batch.
      const batchDup = kept.find((other) => cosineSimilarity(embedding, other.embedding) >= DUPLICATE_SIMILARITY_THRESHOLD);
      if (batchDup) {
        const score = cosineSimilarity(embedding, batchDup.embedding);
        outcome.reason = `duplicate of batch candidate "${batchDup.candidate.name}"`;
        outcome.duplicateOf = batchDup.candidate.name;
        outcome.duplicateScore = round6(score);
        report.duplicatesDropped += 1;
        continue;
      }

      kept.push({ candidate, embedding, metadataEmbedding, outcome });
    }

    report.validated = kept.length;
    return kept;
  }

  // -- stages 4+5: evaluation + proposal --------------------------------------

  /** Evaluate each surviving candidate; passed ones enter the approval queue. */
  private async evaluateAndPropose(
    validated: ValidatedCandidate[],
    report: CaptureReport,
  ): Promise<CaptureCandidate[]> {
    const proposed: CaptureCandidate[] = [];
    for (const item of validated) {
      let verdict: { passed: boolean; reason: string };
      try {
        verdict = await this.evaluator.eval(item.candidate);
      } catch (e) {
        verdict = { passed: false, reason: `evaluator error: ${toEngineError(e).message}` };
      }
      if (!verdict.passed) {
        report.evalFailed += 1;
        item.outcome.reason = `evaluator: ${verdict.reason}`;
        continue;
      }

      try {
        const written = await this.writer.writeProposed(item.candidate);
        report.proposed.push(written.name);
        item.outcome.outcome = "proposed";
        item.outcome.reason = "proposed to the approval queue";
        item.outcome.name = written.name;
        proposed.push({ ...item.candidate, name: written.name });
      } catch (e) {
        item.outcome.reason = `write failed: ${toEngineError(e).message}`;
      }
    }
    return proposed;
  }

  // -- helpers -----------------------------------------------------------------

  /** Normalize one mined procedure into a candidate (or a drop reason). */
  private normalize(
    raw: MinedProcedure,
    input: CaptureInput,
  ): { ok: true; candidate: CaptureCandidate } | { ok: false; reason: string } {
    const name = raw.name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (name.length === 0) {
      return { ok: false, reason: "name empty after slugification" };
    }

    const description = clamp(raw.description, MAX_DESCRIPTION_LENGTH);
    if (description.length === 0) {
      return { ok: false, reason: "description empty" };
    }
    const whenToUse = clamp(raw.whenToUse, MAX_WHEN_TO_USE_LENGTH);

    let steps = raw.steps.map((step) => step.trim()).filter((step) => step.length > 0);
    if (steps.length < 2) {
      return { ok: false, reason: `only ${steps.length} step(s); need 2-8` };
    }
    if (steps.length > 8) {
      steps = steps.slice(0, 8); // WHY: keep the instruction prefix, drop the tail
    }

    return {
      ok: true,
      candidate: {
        name,
        description,
        whenToUse,
        steps,
        provenance: { runId: input.runId },
      },
    };
  }

  /**
   * Highest-similarity live catalog record at or above the threshold.
   *
   * Two signals, both real cosineSimilarity checks against the SAME
   * deterministic embedder:
   * 1. **metadata** — candidate (name+description+whenToUse) vs the record's
   *    metadata re-embedded from its stored fields. A re-proposed skill has
   *    near-identical metadata, so this crosses 0.85 reliably; the stored
   *    record embedding would NOT (it includes the body head for goal
   *    matching, which dilutes the comparison).
   * 2. **content** — candidate full embedding (steps included) vs the stored
   *    record embedding; catches a renamed skill whose content matches.
   */
  private async findCatalogDuplicate(
    fullEmbedding: readonly number[],
    metadataEmbedding: readonly number[],
  ): Promise<{ name: string; score: number } | null> {
    const live = await this.deps.store.list();
    let best: { name: string; score: number } | null = null;
    for (const record of live) {
      if (record.status !== "approved" && record.status !== "proposed") continue;

      const recordMeta = skillEmbedding({
        name: record.name,
        description: record.description,
        whenToUse: record.whenToUse,
      });
      const metaScore = cosineSimilarity(metadataEmbedding, recordMeta);
      let score = metaScore;

      const recordEmbedding = record.embedding;
      if (recordEmbedding && recordEmbedding.length > 0) {
        score = Math.max(score, cosineSimilarity(fullEmbedding, recordEmbedding));
      }

      if (score >= DUPLICATE_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
        best = { name: record.name, score };
      }
    }
    return best;
  }
}

/** Clip to a maximum length with an ellipsis marker. */
function clamp(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

/** Round to 6 decimals (report determinism). */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
