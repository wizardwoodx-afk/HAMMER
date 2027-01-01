// runtime/synthesize.ts — the final-answer composer (Spec §7.5 step 6).
/**
 * Deterministic input assembly + the synthesis system prompt + the structured
 * output schema for the big model's final-answer call, plus the local
 * (model-free) key-fact extractor the runtime records into memory on success.
 *
 * Contract (Spec §5.4 outer horizon + §7.5): the answer MUST cite evidence by
 * step id and artifact ref, never invent results, and explicitly separate
 * what was verified from what was assumed. The runtime enforces the char cap
 * (4000) after the model returns; the merge step appends the structured
 * `verifiedClaims` / `openRisks` sections to the markdown body so the final
 * document is self-describing.
 */

import { z } from "zod";
import type { Plan, PlanStep } from "../shared/plan";
import type { StepOutcome } from "../executor";
import type { OuterEvidence } from "../verifier";
import { oneLineDigest } from "../shared/text";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Hard cap for the final answer markdown (Spec §7.5 answer budget). */
export const ANSWER_MAX_CHARS = 4000;
/** Max verified-claim bullets carried in the structured output. */
export const VERIFIED_CLAIMS_MAX = 6;
/** Max open-risk bullets carried in the structured output. */
export const OPEN_RISKS_MAX = 4;
/** Max outcome lines rendered into the synthesis input. */
export const OUTCOME_LINES_MAX = 40;
/** Max evidence digest lines rendered into the synthesis input. */
export const EVIDENCE_LINES_MAX = 30;

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

/** The synthesis system prompt (stable — cache-friendly, Spec §5.5). */
export const SYNTHESIS_SYSTEM = [
  "You are the synthesizer of an agent engine. You receive the goal, the executed plan,",
  "the per-step outcomes, and the verifier's collected evidence for ONE completed run.",
  "Write the final answer for the user in markdown.",
  "",
  "Rules:",
  "1. Cite evidence by step id (e.g. [s3]) and artifact ref (e.g. artifact s3/obs-0001)",
  "   for every factual claim about what was done or produced.",
  "2. NEVER invent results, file contents, or command outputs. If the evidence does not",
  "   state it, say what was attempted instead of what happened.",
  "3. State explicitly what was VERIFIED (a passing check backs it) versus what was",
  "   ASSUMED (an assumption from the plan, or an unchecked observation).",
  "4. Be concise: the answer is capped at 4000 characters. Lead with the outcome,",
  "   then the evidence-backed detail, then caveats.",
  "5. `verifiedClaims` (max 6): one-line claims that a passing check or observation",
  "   directly supports, each naming its step id.",
  "6. `openRisks` (max 4): unresolved risks, failed checks, or assumptions the user",
  "   should review before trusting the result.",
  "7. Output ONLY the JSON object with keys `answer`, `verifiedClaims`, `openRisks`.",
].join("\n");

/** The structured output schema for the synthesis call. */
export const SynthesisSchema = z.object({
  /** Final answer markdown with [sN] citations. */
  answer: z.string().min(1),
  /** ≤6 evidence-backed one-liners. */
  verifiedClaims: z.array(z.string().min(1)).max(VERIFIED_CLAIMS_MAX).default([]),
  /** ≤4 unresolved risks / assumptions. */
  openRisks: z.array(z.string().min(1)).max(OPEN_RISKS_MAX).default([]),
});
export type SynthesisModel = z.infer<typeof SynthesisSchema>;

// ---------------------------------------------------------------------------
// Input assembly (deterministic)
// ---------------------------------------------------------------------------

/** Everything the synthesis input needs (all already-redacted digests). */
export interface SynthesisSources {
  goal: string;
  plan: Plan;
  outcomes: readonly StepOutcome[];
  evidence: OuterEvidence;
}

/**
 * Build the deterministic synthesis user message. Order is fixed: goal →
 * assumptions → step table (id, action, status) → outcome lines → evidence
 * digest lines. Same inputs ⇒ byte-identical prompt (CONVENTIONS §4).
 *
 * @param sources - the run's terminal state.
 * @returns the user message content.
 */
export function buildSynthesisInput(sources: SynthesisSources): string {
  const { goal, plan, outcomes, evidence } = sources;
  const lines: string[] = [];

  lines.push("## Goal", "", goal, "");

  if (plan.assumptions.length > 0) {
    lines.push("## Assumptions (stated at planning time)", "");
    for (const a of plan.assumptions) lines.push(`- ${a}`);
    lines.push("");
  }

  lines.push("## Plan steps", "");
  for (const step of plan.steps) {
    lines.push(`- ${step.id} [${step.status}] ${step.action} — ${step.title}`);
  }
  lines.push("");

  lines.push("## Outcomes", "");
  if (outcomes.length === 0) {
    lines.push("(no step outcomes recorded)");
  } else {
    for (const outcome of outcomes.slice(0, OUTCOME_LINES_MAX)) {
      const err = outcome.error ? ` error=${oneLineDigest(outcome.error, 120)}` : "";
      const ref = outcome.resultRef ? ` ref=${outcome.resultRef}` : "";
      lines.push(`- ${outcome.stepId} ${outcome.status} attempts=${outcome.attempts}${ref}${err}`);
    }
    if (outcomes.length > OUTCOME_LINES_MAX) {
      lines.push(`- … ${outcomes.length - OUTCOME_LINES_MAX} more outcomes omitted`);
    }
  }
  lines.push("");

  lines.push("## Evidence (verifier-collected)", "");
  if (evidence.digestLines.length === 0) {
    lines.push("(no evidence collected)");
  } else {
    for (const line of evidence.digestLines.slice(0, EVIDENCE_LINES_MAX)) {
      lines.push(`- ${line}`);
    }
    if (evidence.digestLines.length > EVIDENCE_LINES_MAX) {
      lines.push(`- … ${evidence.digestLines.length - EVIDENCE_LINES_MAX} more evidence lines omitted`);
    }
  }
  if (evidence.artifactRefs.length > 0) {
    lines.push("", "Artifact refs: " + evidence.artifactRefs.slice(0, 10).join(", "));
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Output shaping
// ---------------------------------------------------------------------------

/**
 * Merge the model's structured output into the final answer document: the
 * markdown body, then "Verified claims" and "Open risks" sections, capped at
 * {@link ANSWER_MAX_CHARS}.
 *
 * @param model - the validated model output.
 * @returns the final answer markdown (capped).
 */
export function mergeAnswerDoc(model: SynthesisModel): string {
  const sections: string[] = [model.answer.trim()];
  if (model.verifiedClaims.length > 0) {
    sections.push("", "### Verified claims", "", ...model.verifiedClaims.map((c) => `- ${c}`));
  }
  if (model.openRisks.length > 0) {
    sections.push("", "### Open risks", "", ...model.openRisks.map((r) => `- ${r}`));
  }
  const doc = sections.join("\n");
  if (doc.length <= ANSWER_MAX_CHARS) return doc;
  // Cap mid-document with an explicit marker — never a silent truncation.
  return `${doc.slice(0, ANSWER_MAX_CHARS - 1)}…`;
}

// ---------------------------------------------------------------------------
// Local key-fact extraction (no model — Spec §7.5 step 6 memory write)
// ---------------------------------------------------------------------------

/**
 * Extract the top key facts from a final answer deterministically: sentences
 * that cite a step (`[sN]`) or contain concrete signals (numbers, paths,
 * URLs) rank first. Used to record workspace-scope memory on success without
 * an extra model call.
 *
 * @param answer - the final answer markdown.
 * @param limit - max facts returned (default 3).
 * @returns one-line facts, best first.
 */
export function extractKeyFacts(answer: string, limit = 3): string[] {
  const candidates = answer
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*#>\s]+/, "").trim())
    .filter((s) => s.length >= 20 && s.length <= 240);
  const score = (sentence: string): number => {
    let s = 0;
    if (/\[s\d+\]/.test(sentence)) s += 3; // evidence citation
    if (/\d/.test(sentence)) s += 1; // concrete number
    if (/\/[\w.-]+\/|[\w-]+\.[a-z]{2,4}/i.test(sentence)) s += 1; // path or URL
    if (/^(verified|created|wrote|passed|completed|built|fixed)/i.test(sentence)) s += 1;
    return s;
  };
  return candidates
    .map((sentence) => ({ sentence, s: score(sentence) }))
    .filter((c) => c.s >= 2)
    .sort((a, b) => b.s - a.s || a.sentence.localeCompare(b.sentence))
    .slice(0, limit)
    .map((c) => c.sentence);
}

/** True when a step's outcome marks it as world-changing evidence (helper). */
export function outcomeCitesStep(outcome: StepOutcome, step: PlanStep): boolean {
  return outcome.stepId === step.id && outcome.status === "done";
}

/**
 * The deterministic fallback answer when the synthesis model is unavailable
 * (budget exhausted, all providers down): a compact outcome digest with the
 * same evidence citations the model answer would carry. A degraded answer
 * beats a dead run — the verifier still grades it, so the run terminates
 * through the normal path instead of crashing on synthesis.
 *
 * @param goal - the run's goal.
 * @param outcomes - the recorded step outcomes.
 * @returns the capped digest answer markdown.
 */
export function buildDegradedAnswer(goal: string, outcomes: readonly StepOutcome[]): string {
  const lines: string[] = [
    "## Result digest",
    "",
    `Goal: ${goal}`,
    "",
  ];
  if (outcomes.length === 0) {
    lines.push("(no step outcomes recorded)");
  } else {
    for (const outcome of outcomes.slice(0, OUTCOME_LINES_MAX)) {
      const err = outcome.error ? ` — error: ${oneLineDigest(outcome.error, 120)}` : "";
      const ref = outcome.resultRef ? ` (artifact ${outcome.resultRef})` : "";
      lines.push(`- ${outcome.stepId} ${outcome.status}${ref}${err}`);
    }
    if (outcomes.length > OUTCOME_LINES_MAX) {
      lines.push(`- … ${outcomes.length - OUTCOME_LINES_MAX} more outcomes omitted`);
    }
  }
  lines.push(
    "",
    "_Synthesis model unavailable; this is the deterministic outcome digest " +
      "produced without a model call (Spec §5.4 degraded path)._",
  );
  return lines.join("\n").slice(0, ANSWER_MAX_CHARS);
}
