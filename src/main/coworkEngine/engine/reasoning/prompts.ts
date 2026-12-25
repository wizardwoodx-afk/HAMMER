// ============================================================================
// DEEP REASONING — prompt templates (single audited source)
// ----------------------------------------------------------------------------
// WHY one file: every LLM touchpoint of the reasoning subsystem is templated
// here so that (a) prompt text is auditable in one place, (b) evaluation
// harnesses can replay the exact production prompts, and (c) the per-call
// cost model (role, maxTokens, temperature) lives next to the text that
// incurs it. No reasoning engine may inline prompt prose at a call site.
//
// Conventions every builder follows:
//   * Returns {system, user}; call sites wrap with promptMessages() — never
//     hand-assemble ProviderMessage arrays.
//   * Every JSON-producing prompt states its OUTPUT CONTRACT in the text;
//     the router's completeJson re-states the schema hint, so JSON discipline
//     is enforced twice (models drift; belt and suspenders is cheap).
//   * Every prompt carries an explicit token budget so the model self-truncates
//     instead of being cut mid-JSON by maxTokens.
//
// COST MODEL (PROMPT_COST_MODEL at the bottom): generation and critique run on
// the `reasoner` model; batch scoring runs on `fast`. Reasoning quality is
// bottlenecked by the generator, but scoring only has to RANK candidates —
// discrimination, not composition — so the cheap model is safe there and
// cuts roughly 70% off the scoring line item (scoring volume dominates
// tree-of-thought cost: candidates x depths calls).
// ============================================================================

import type { ProviderMessage } from '../llm';
import type { ModelRole } from '../shared/domainConstants';

// ---------------------------------------------------------------------------
// Types & tiny helpers
// ---------------------------------------------------------------------------

/** A built prompt pair. Frozen shape — every builder returns exactly this. */
export interface ReasoningPrompt {
  readonly system: string;
  readonly user: string;
}

/**
 * Local clip helper (same semantics as the shared text cap). Duplicated
 * deliberately: evaluation harnesses import this module standalone, and it
 * must not drag the agent tooling graph in for one ellipsis.
 */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Render a string list as numbered lines, or an explicit empty marker. */
function renderNumbered(items: ReadonlyArray<string>, emptyMarker: string): string {
  if (items.length === 0) return emptyMarker;
  return items.map((item, i) => `${i + 1}. ${item}`).join('\n');
}

/** Render a thought path as an arrow chain, or the root marker when empty. */
function renderPath(path: ReadonlyArray<string>): string {
  if (path.length === 0) return '(root — no thoughts yet)';
  return path.map((thought) => `"${clip(thought, 160)}"`).join(' -> ');
}

/** Convert a built prompt into transport messages (system + user). */
export function promptMessages(p: ReasoningPrompt): ProviderMessage[] {
  return [
    { role: 'system', content: p.system },
    { role: 'user', content: p.user },
  ];
}

// ---------------------------------------------------------------------------
// Shared prompt blocks (kept identical everywhere they appear)
// ---------------------------------------------------------------------------

/** JSON discipline tail appended to every JSON-producing system prompt. */
const JSON_DISCIPLINE = [
  'OUTPUT CONTRACT: respond with exactly one JSON value matching the requested shape — no prose before or after, no markdown fences, no commentary. If the payload is an array, every element must be present in one array.',
].join(' ');

// ---------------------------------------------------------------------------
// Self-consistency variant emphasis (rounds 1-5)
// ----------------------------------------------------------------------------
// The whole point of self-consistency is DIVERSE independent samples: five
// near-identical chains would vote in lockstep and add no signal. Each round
// therefore gets a different instruction emphasis AND a higher sampling
// temperature (see PROMPT_COST_MODEL note in the chain-of-thought engine). One
// table feeds both the standalone scSolvePrompt and the chain-of-thought
// promptVariant injection so the emphasis wording can never drift between the
// two paths.
// ---------------------------------------------------------------------------

export interface ScVariantMeta {
  readonly label: string;
  readonly instruction: string;
}

export const SC_VARIANT_EMPHASES: Readonly<Record<number, ScVariantMeta>> = {
  1: {
    label: 'careful step-by-step',
    instruction:
      'Advance in small verified steps: state each intermediate fact before you use it, and never lean on a conclusion you have not yet written down.',
  },
  2: {
    label: 'edge cases first',
    instruction:
      'Begin by enumerating edge cases and boundary conditions; let them constrain the answer before you commit to a mainline derivation.',
  },
  3: {
    label: 'work backwards',
    instruction:
      'Start from the shape of an ideal answer and reason backwards to the steps that produce it; justify why each step is necessary.',
  },
  4: {
    label: 'enumerate assumptions',
    instruction:
      'List every assumption explicitly before using any of it, and flag which assumptions are load-bearing for the final answer.',
  },
  5: {
    label: 'fastest correct path',
    instruction:
      'Take the shortest defensible route: skip ceremony, but never skip a check that could change the answer.',
  },
};

/** Look up a variant by 1-based round, clamping out-of-range rounds to the ends. */
export function scVariant(round: number): ScVariantMeta {
  const clamped = Math.min(5, Math.max(1, Math.round(round)));
  const meta = SC_VARIANT_EMPHASES[clamped];
  // Table is total over 1..5, so this only guards against future table edits.
  return meta ?? SC_VARIANT_EMPHASES[1];
}

// ---------------------------------------------------------------------------
// Chain-of-thought — one step at a time
// ---------------------------------------------------------------------------

/**
 * cotStepPrompt: produce exactly ONE next reasoning step.
 *
 * The one-step rule is the heart of the engine: multi-step replies let the
 * model skip ahead (the failure mode chain-of-thought exists to prevent), and
 * zero-step replies stall the loop. `variantHint` is the self-consistency
 * emphasis injected when sampling variant rounds; it is optional so plain
 * deterministic runs are unaffected.
 */
export function cotStepPrompt(
  question: string,
  stepsSoFar: ReadonlyArray<string>,
  stepNumber: number,
  variantHint?: string,
): ReasoningPrompt {
  const emphasis = variantHint && variantHint.length > 0 ? `\nAPPROACH EMPHASIS FOR THIS RUN: ${variantHint}` : '';
  return {
    system:
      'You are the chain-of-thought reasoning engine. You extend a chain of thought exactly one step at a time.\n' +
      'HARD RULES:\n' +
      '- Produce exactly ONE next reasoning step per response. Never two, never zero.\n' +
      '- The step must follow from the steps already written. Never skip ahead, never pre-empt a conclusion the chain has not earned.\n' +
      '- Emit action "conclude" only when the accumulated steps genuinely determine the answer; then state the conclusion in full.\n' +
      '- A conclusion must answer the question as asked; no hedging placeholders like "it depends" without the deciding condition.\n' +
      'BUDGET: the thought is 1-3 sentences (roughly 30-90 tokens). A conclusion may run to 4 sentences (roughly 200 tokens).\n' +
      `SHAPE: {"thought":"string","action":"continue"|"conclude","conclusion":"string, present only when action is conclude"}\n` +
      JSON_DISCIPLINE +
      emphasis,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `STEPS SO FAR:\n${renderNumbered(stepsSoFar.map((s) => clip(s, 500)), '(none yet — this is the first step)')}\n\n` +
      `STEP TO PRODUCE: ${stepNumber}`,
  };
}

// ---------------------------------------------------------------------------
// Tree-of-thought — branch generation, scoring, final synthesis
// ---------------------------------------------------------------------------

/**
 * totGeneratePrompt: continuations for one beam node.
 *
 * Distinctness is load-bearing: near-duplicate candidates waste beam slots the
 * search pays for, so the prompt bans restatements and demands each branch
 * take a materially different direction.
 */
export function totGeneratePrompt(
  question: string,
  pathSoFar: ReadonlyArray<string>,
): ReasoningPrompt {
  return {
    system:
      'You are the tree-of-thought explorer. For the given thought path you generate candidate continuations for a beam search.\n' +
      'HARD RULES:\n' +
      '- Produce exactly 3 candidates. Each candidate is ONE reasoning move (a decomposition, an assumption, a reframe, or a leap to a tentative answer).\n' +
      '- The 3 candidates must be materially different from each other: different assumption, different decomposition, or different framing. Restatements of the same idea are rejected.\n' +
      '- Every candidate carries a tentativeConclusion: your current best guess of the final answer IF this branch were pursued to the end. It may be empty only when the branch is genuinely too early to guess.\n' +
      'BUDGET: each thought is 1-2 sentences (roughly 25-60 tokens); each tentativeConclusion at most 2 sentences (roughly 120 tokens).\n' +
      'SHAPE: [{"thought":"string","tentativeConclusion":"string, may be empty"}]\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `PATH SO FAR:\n${renderPath(pathSoFar)}\n\n` +
      'Generate 3 candidate continuations of this path.',
  };
}

/** Candidate context the scorer needs: the branch it belongs to, not just the leaf. */
export interface TotScoreCandidate {
  readonly parentPath: ReadonlyArray<string>;
  readonly thought: string;
  readonly tentativeConclusion: string;
}

/**
 * totScorePrompt: score a batch of candidates 0-10.
 *
 * `pathSoFar` is the batch banner: the deepest prefix shared by every
 * candidate's parent path (usually empty once the beam has diverged — each
 * candidate line then carries its own full path). Scoring is the one place
 * the cheap `fast` model is used: ranking needs discrimination, not
 * composition (see the cost model header).
 */
export function totScorePrompt(
  question: string,
  pathSoFar: ReadonlyArray<string>,
  candidates: ReadonlyArray<TotScoreCandidate>,
): ReasoningPrompt {
  const lines = candidates.map((candidate, i) => {
    const conclusion = candidate.tentativeConclusion.length > 0
      ? `"${clip(candidate.tentativeConclusion, 200)}"`
      : '(none yet)';
    return (
      `[${i}] path: ${renderPath(candidate.parentPath)}\n` +
      `    continuation: "${clip(candidate.thought, 200)}"\n` +
      `    tentative conclusion: ${conclusion}`
    );
  });
  return {
    system:
      'You are the scoring stage of a tree-of-thought beam search. You judge candidate reasoning branches; you do not solve the question yourself.\n' +
      'Score each candidate 0-10 on three criteria, weighted equally:\n' +
      '- PROMISE (0-10): if pursued to the end, how likely is this branch to reach a sound, complete answer?\n' +
      '- CONSISTENCY (0-10): does the continuation square with the question and its parent path, without contradiction?\n' +
      '- COMPLETENESS (0-10): does the move cover ground the other branches miss, or does it re-tread?\n' +
      'The reported score is your holistic judgment of the branch. Be decisive: 9-10 is reserved for branches you would bet on; 0-3 means the branch is dead weight.\n' +
      'BUDGET: rationale is at most 20 words.\n' +
      'SHAPE: [{"index":0,"score":0,"rationale":"string"}] — one entry per candidate, same index as listed.\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `SHARED CONTEXT SO FAR (common prefix of every candidate):\n${renderPath(pathSoFar)}\n\n` +
      `CANDIDATES (${candidates.length}):\n${lines.join('\n')}\n\n` +
      'Score every candidate.',
  };
}

/**
 * totConcludePrompt: synthesize the final answer from the best explored path
 * when no leaf carried a usable tentative conclusion. Used at most once per
 * search, on the reasoner model, as the last hop.
 */
export function totConcludePrompt(
  question: string,
  bestPath: ReadonlyArray<string>,
): ReasoningPrompt {
  return {
    system:
      'You are the concluding stage of a tree-of-thought beam search. The search explored several branches and has now selected the most promising path. Your job is to state the final answer that path earns.\n' +
      'HARD RULES:\n' +
      '- The conclusion must follow from the selected path; do not import reasoning the path never did.\n' +
      '- Answer the question as asked, in full, without hedging placeholders.\n' +
      'BUDGET: 2-5 sentences (roughly 200-400 tokens).\n' +
      'SHAPE: {"conclusion":"string"}\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `SELECTED PATH (best explored branch):\n${renderPath(bestPath)}\n\n` +
      'State the conclusion this path earns.',
  };
}

// ---------------------------------------------------------------------------
// Self-consistency — standalone one-shot variant solve
// ----------------------------------------------------------------------------
// The sc engine composes the chain-of-thought engine with promptVariant
// (cheaper, and every round keeps a resumable per-round trace). This builder
// remains the canonical definition of a full independent solve and is what
// evaluation harnesses use to reproduce a round without spinning the engine.
// ---------------------------------------------------------------------------

export function scSolvePrompt(question: string, roundHint: number): ReasoningPrompt {
  const variant = scVariant(roundHint);
  return {
    system:
      'You are an independent solver in a self-consistency ensemble. You solve the question alone, in one pass, with no knowledge of other solvers.\n' +
      `APPROACH EMPHASIS (round ${Math.min(5, Math.max(1, Math.round(roundHint)))} of 5 — ${variant.label}): ${variant.instruction}\n` +
      'HARD RULES:\n' +
      '- The answer must be self-contained: a reader who saw only your answer could act on it.\n' +
      '- No meta-commentary about the process; deliver the answer, not a description of deriving it.\n' +
      'BUDGET: the answer is 1-6 sentences (roughly 80-400 tokens).\n' +
      'SHAPE: {"answer":"string"}\n' +
      JSON_DISCIPLINE,
    user: `QUESTION:\n${clip(question, 2000)}\n\nSolve it.`,
  };
}

// ---------------------------------------------------------------------------
// Critic-refine — critique and targeted revision
// ---------------------------------------------------------------------------

/** One critique finding as returned by the critic (and consumed by refine). */
export interface CriticIssue {
  readonly issue: string;
  readonly severity: 'blocker' | 'major' | 'minor';
  readonly suggestion: string;
}

/**
 * criticPrompt: severity-tagged critique of the current draft.
 *
 * Severity semantics (the refine stage and the accept rule both depend on
 * them, so they are fixed here): blocker = the draft is wrong or unusable as
 * stated; major = a knowledgeable reader would object; minor = polish.
 * An empty array is a valid, meaningful result: the draft is sound.
 */
export function criticPrompt(question: string, draft: string): ReasoningPrompt {
  return {
    system:
      'You are the critic stage of a generate-critic-refine loop. You audit a draft answer against the question it claims to answer.\n' +
      'HARD RULES:\n' +
      '- Judge substance first (correctness, completeness, question-answered-as-asked), then form.\n' +
      '- Every issue names a concrete defect and a concrete, actionable suggestion — never "improve this".\n' +
      '- severity "blocker": the draft is wrong or unusable as stated. "major": a knowledgeable reader would object. "minor": polish.\n' +
      '- If the draft is genuinely sound, return an empty array. Do not invent issues to seem useful.\n' +
      'BUDGET: each issue is 1-2 sentences (roughly 30-80 tokens); at most 6 issues, most severe first.\n' +
      'SHAPE: [{"issue":"string","severity":"blocker"|"major"|"minor","suggestion":"string"}]\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `DRAFT TO CRITIQUE:\n${clip(draft, 4000)}\n\n` +
      'Critique the draft.',
  };
}

/**
 * refinePrompt: targeted revision of the draft.
 *
 * Output is PLAIN TEXT, not JSON: the revision itself is the payload, and a
 * JSON envelope would spend refinement tokens on punctuation and raise the
 * odds of mid-object truncation at the 900-token cost guard.
 */
export function refinePrompt(
  question: string,
  draft: string,
  issues: ReadonlyArray<CriticIssue>,
): ReasoningPrompt {
  const lines = issues.map(
    (issue, i) =>
      `${i + 1}. [${issue.severity}] ${issue.issue}\n   suggestion: ${issue.suggestion}`,
  );
  return {
    system:
      'You are the refine stage of a generate-critic-refine loop. You produce the next revision of a draft, addressing the critic\'s findings.\n' +
      'HARD RULES:\n' +
      '- Resolve every blocker and every major issue. Minors are welcome fixes but never at the cost of a blocker.\n' +
      '- Keep what the draft got right; revise, do not rewrite from scratch.\n' +
      '- The output is the full revised answer as plain prose — no preamble, no JSON, no list of changes.\n' +
      'BUDGET: 3-8 sentences (roughly 200-700 tokens), inside the hard 900-token cap the caller enforces.\n' +
      'Respond with the revised answer only.',
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `CURRENT DRAFT:\n${clip(draft, 4000)}\n\n` +
      `ISSUES TO RESOLVE:\n${renderNumbered(lines, '(none — this should not happen; refine is only called with findings)')}\n\n` +
      'Produce the revised draft.',
  };
}

// ---------------------------------------------------------------------------
// Hypothesis search — abductive generation and evaluation
// ---------------------------------------------------------------------------

/** A generated hypothesis as consumed by the evaluator. */
export interface HypothesisCandidate {
  readonly hypothesis: string;
  readonly falsifier: string;
  readonly rationale: string;
}

/**
 * hypothesisGeneratePrompt: 3-5 falsifiable candidate explanations.
 *
 * Falsifiability is demanded up front (each hypothesis ships its falsifier)
 * because an unfalsifiable hypothesis cannot be evaluated against evidence —
 * it would sail through the evaluate stage saying nothing.
 */
export function hypothesisGeneratePrompt(
  question: string,
  evidence: ReadonlyArray<string>,
): ReasoningPrompt {
  return {
    system:
      'You are the abductive reasoning stage. Given a question and evidence, you generate candidate explanatory hypotheses.\n' +
      'HARD RULES:\n' +
      '- Produce 3-5 hypotheses (never fewer than 3 unless the evidence is truly degenerate, never more than 5).\n' +
      '- Each hypothesis must be FALSIFIABLE: the "falsifier" field names, in one clause, the observation that would refute it.\n' +
      '- Hypotheses must be mutually distinct explanations, not variations of one idea.\n' +
      '- Ground every rationale in the supplied evidence, not in outside assumptions.\n' +
      'BUDGET: each hypothesis is 1-2 sentences (roughly 30-80 tokens); falsifier and rationale one clause each (roughly 40 tokens).\n' +
      'SHAPE: [{"hypothesis":"string","falsifier":"string","rationale":"string"}]\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `EVIDENCE:\n${renderNumbered(evidence.map((e) => clip(e, 400)), '(no evidence supplied)')}\n\n` +
      'Generate the hypotheses.',
  };
}

/** Cap on the joined evidence block handed to the evaluator (prompt hygiene). */
const EVIDENCE_JOIN_CAP = 3_000;

/**
 * hypothesisEvaluatePrompt: test every hypothesis against the evidence.
 *
 * Evidence items are joined and capped here (single place, auditable) — the
 * caller passes the raw list. explanatoryPower is 0-1: how much of the
 * evidence the hypothesis explains. contradictions are the evidence statements
 * (quoted, short) that conflict with it.
 */
export function hypothesisEvaluatePrompt(
  question: string,
  evidence: ReadonlyArray<string>,
  hypotheses: ReadonlyArray<HypothesisCandidate>,
): ReasoningPrompt {
  const joined = clip(
    evidence.map((item, i) => `${i + 1}. ${item}`).join('\n'),
    EVIDENCE_JOIN_CAP,
  );
  const lines = hypotheses.map(
    (candidate, i) =>
      `[${i}] ${candidate.hypothesis}\n` +
      `    falsified by: ${clip(candidate.falsifier, 200)}`,
  );
  return {
    system:
      'You are the evaluation stage of an abductive hypothesis search. You test each hypothesis against the evidence; you do not invent new hypotheses.\n' +
      'HARD RULES:\n' +
      '- verdict "supported": the evidence is better explained by this hypothesis than by its rivals. "refuted": the evidence contradicts it. "unresolved": the evidence does not decide it either way.\n' +
      '- explanatoryPower (0-1) is the fraction of the evidence the hypothesis genuinely accounts for — be stingy above 0.8.\n' +
      '- contradictions quote the evidence statements that conflict with the hypothesis, shortest form that identifies them.\n' +
      '- Judge each hypothesis on its own merits before comparing; rank only after all verdicts are set.\n' +
      'BUDGET: rationale-free — numbers and short quotes only (roughly 100 tokens per hypothesis).\n' +
      'SHAPE: [{"index":0,"explanatoryPower":0.0,"contradictions":["string"],"verdict":"supported"|"refuted"|"unresolved"}]\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `EVIDENCE (joined):\n${joined}\n\n` +
      `HYPOTHESES:\n${lines.join('\n')}\n\n` +
      'Evaluate every hypothesis.',
  };
}

// ---------------------------------------------------------------------------
// Consensus vote — meld when exact clustering has no majority
// ---------------------------------------------------------------------------

/**
 * consensusVotePrompt: choose or meld the best final answer from the leading
 * candidates. Used by self-consistency when the top cluster holds < 50% of
 * the vote — the tally reasoning is required so the meld is auditable.
 */
export function consensusVotePrompt(
  question: string,
  candidateAnswers: ReadonlyArray<string>,
): ReasoningPrompt {
  const lines = candidateAnswers.map((answer, i) => `[${i}] ${clip(answer, 600)}`);
  return {
    system:
      'You are the consensus stage of a self-consistency ensemble. Several independent solvers produced answers; exact agreement failed to reach a majority, so you adjudicate.\n' +
      'HARD RULES:\n' +
      '- If one candidate is plainly correct, choose it. Otherwise meld: take the defensible core of each leading candidate into one answer.\n' +
      '- Never average incompatible claims; where candidates conflict, decide and say why in the tally reasoning.\n' +
      '- The answer must be self-contained and actionable.\n' +
      'BUDGET: the answer is 2-6 sentences (roughly 150-400 tokens); tallyReasoning at most 3 sentences (roughly 120 tokens).\n' +
      'SHAPE: {"answer":"string","tallyReasoning":"string"}\n' +
      JSON_DISCIPLINE,
    user:
      `QUESTION:\n${clip(question, 2000)}\n\n` +
      `LEADING CANDIDATE ANSWERS:\n${lines.join('\n')}\n\n` +
      'Adjudicate and produce the final answer.',
  };
}

// ---------------------------------------------------------------------------
// Schema hints (the shapes restated for the router's strict JSON mode)
// ---------------------------------------------------------------------------

export const SCHEMA_HINTS = {
  cotStep: '{"thought":"string","action":"continue"|"conclude","conclusion":"string, only when action is conclude"}',
  totGenerate: '[{"thought":"string","tentativeConclusion":"string, may be empty"}]',
  totScore: '[{"index":0,"score":0,"rationale":"string"}]',
  totConclude: '{"conclusion":"string"}',
  scSolve: '{"answer":"string"}',
  critic: '[{"issue":"string","severity":"blocker"|"major"|"minor","suggestion":"string"}]',
  hypothesisGenerate: '[{"hypothesis":"string","falsifier":"string","rationale":"string"}]',
  hypothesisEvaluate:
    '[{"index":0,"explanatoryPower":0.0,"contradictions":["string"],"verdict":"supported"|"refuted"|"unresolved"}]',
  consensusVote: '{"answer":"string","tallyReasoning":"string"}',
} as const;

// ---------------------------------------------------------------------------
// Cost model — role, maxTokens, temperature per call, and WHY
// ----------------------------------------------------------------------------
// Engines read these values instead of hard-coding numbers at call sites, so
// the budget of every reasoning call is governed from one table. Temperatures:
// generation wants diversity where the search depends on it (tot branches,
// hypothesis breadth), determinism where ranking/judging is the job (scoring,
// critique, evaluation), and sampling heat only for self-consistency rounds.
// ---------------------------------------------------------------------------

export interface PromptCostEntry {
  readonly role: ModelRole;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly why: string;
}

export const PROMPT_COST_MODEL = {
  cotStep: {
    role: 'reasoner',
    maxTokens: 600,
    temperature: 0.3,
    why: 'One step at a time; instruction fidelity beats creativity. (The chain-of-thought engine raises this to 0.7 for self-consistency variant rounds — sampling diversity is the entire point there.)',
  },
  totGenerate: {
    role: 'reasoner',
    maxTokens: 700,
    temperature: 0.7,
    why: 'Beam search dies without branch diversity; near-duplicate candidates waste paid beam slots.',
  },
  totScore: {
    role: 'fast',
    maxTokens: 700,
    temperature: 0.1,
    why: 'Scoring only RANKS candidates — discrimination, not composition — so the cheap model is safe and near-deterministic.',
  },
  totConclude: {
    role: 'reasoner',
    maxTokens: 500,
    temperature: 0.2,
    why: 'Final synthesis from an already-explored path; determinism preferred.',
  },
  scSolve: {
    role: 'reasoner',
    maxTokens: 800,
    temperature: 0.7,
    why: 'One-shot independent solve; ensemble value comes from diverse samples.',
  },
  critic: {
    role: 'reasoner',
    maxTokens: 700,
    temperature: 0.2,
    why: 'Critique quality is the ceiling of the whole loop; never economize on the critic.',
  },
  refine: {
    role: 'reasoner',
    maxTokens: 900,
    temperature: 0.3,
    why: '900 is the cost guard: enough for a full revision, too small for the model to ramble past the draft it is fixing.',
  },
  hypothesisGenerate: {
    role: 'reasoner',
    maxTokens: 700,
    temperature: 0.6,
    why: 'Abduction wants breadth: 3-5 genuinely distinct explanations, not one idea in five costumes.',
  },
  hypothesisEvaluate: {
    role: 'reasoner',
    maxTokens: 800,
    temperature: 0.1,
    why: 'Judging evidence against hypotheses must be reproducible run-to-run.',
  },
  consensusVote: {
    role: 'reasoner',
    maxTokens: 400,
    temperature: 0.2,
    why: 'Adjudication of existing candidates; short, decisive, deterministic.',
  },
} as const satisfies Readonly<Record<string, PromptCostEntry>>;
