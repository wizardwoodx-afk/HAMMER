/**
 * ----------------------------------------------------------------------------
 *
 * Six goal packs for writing-class runs: long drafts, doc rewrites, editing
 * passes, translation-lite, summary packs, and outline-to-draft. The voice
 * stays the author's; the packs add structure, not style.
 *
 */

import type { CriterionKindValue, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this family. */
export const writingPacksName: string = "Writing Goal Packs";

/** What this family exists to do, in one real sentence. */
export const writingPacksPurpose: string =
  "The writing packs give prose goals a starting plan: the criteria that make a draft checkable, the passes that class of writing usually takes, and the rule that the author's voice outranks the pack's habits.";

/** How packs relate to a session. */
export const writingPackDesignNote: string =
  "A pack is a template, not a plan. The planner fits the templates to the stated writing goal and drops the rest; the pack supplies passes and counts, the user supplies the words that matter.";

/** The voice clause for this family. */
export const writingVoiceNote: string =
  "Editing fixes, it does not rewrite. A writing session never flattens the author's voice into the house voice by default; matching the house voice is a rewrite goal, stated as one, never a side effect.";

/** How to read the criteria templates. */
export const writingCriteriaTemplateNote: string =
  "Criteria templates are kinds with params: file-exists takes a path, count-reaches takes a target, text-matches takes a pattern, and custom-check keeps the check verbatim. Placeholder params in braces get filled from the goal line or the outline step.";

/** How to read the step templates. */
export const writingStepTemplateNote: string =
  "Step templates run in the order that class of writing usually works. Every pack reads the whole piece before changing any of it, because a pass that starts editing at the first sentence optimizes the wrong things first.";

/** How to read the preferred tactics. */
export const writingTacticNote: string =
  "Preferred tactic ids reference the tactics family registry: shrink-the-step, swap-the-angle, verify-a-slice, bisect-the-input, reverse-the-order, read-the-error-first, repro-before-fix, dry-run-first, batch-by-kind, timebox-and-switch, rest-and-reread, ask-one-question. A pack names preferences; the tactics family owns the definitions.";

/** What stays out of scope in this family. */
export const writingScopeNote: string =
  "No writing pack publishes, sends, or files anything. The draft is written to the named path and the receipt says where; distribution is the user's gate.";

/** Why six packs and not more. */
export const writingPackCountNote: string =
  "Six covers the writing work that repeats: a long draft, a rewrite, an editing pass, a plain translation, a summary pack, and expanding an outline. A shape that mixes these starts from the nearest pack and says what was dropped.";

// ---------------------------------------------------------------------------
// Pack: long draft.
// ---------------------------------------------------------------------------

/** The long draft pack: outline frozen, sections budgeted, drafted one section at a time. */
export const writingLongDraftPack: DriveGoalPack = {
  id: "writing-long-draft",
  name: "Long Draft",
  goalClass: "long-draft",
  purpose:
    "Write a long draft to a named path: outline frozen first, words budgeted per section, sections drafted one at a time, transitions stitched after, and a full read-through before the receipt.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The draft reaches the word target the plan set.",
      params: { target: "{word-target}" },
    },
    {
      kind: "file-exists",
      description: "The draft exists at the path the plan names.",
      params: { path: "{draft-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every section in the frozen outline exists in the draft.",
      params: { target: "{section-count}" },
    },
    {
      kind: "custom-check",
      description: "Each section carries one job, stated in its first line, and every paragraph serves it.",
      params: { check: "each section has one job stated in its first line" },
    },
  ],
  stepTemplates: [
    { title: "Freeze the outline", why: "Headings and their order, agreed before drafting; a moving outline dissolves a long draft." },
    { title: "Budget the words", why: "A target per section, summing to the goal, so section three does not eat the word count." },
    { title: "Draft section by section", why: "One section per move, in outline order; drafting is not the place to jump around." },
    { title: "Stitch the transitions", why: "Read the seams and fix them; sections written apart rarely join themselves." },
    { title: "Read the whole once", why: "One full read-through for flow and repeats before the criteria run." },
  ],
  preferTactics: ["shrink-the-step", "batch-by-kind", "rest-and-reread"],
  notes: [
    "The outline freeze is the one place the session asks a question; after it, drafting runs without re-litigating structure.",
    "Word budgets are floors and ceilings at once; a section under budget by half gets one question, not silent padding.",
    "The full read-through happens before verification, so the criteria check a draft that hangs together.",
    "Research needed mid-draft gets timeboxed; the timebox-and-switch tactic exists so a fact-check does not become the session.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: doc rewrite.
// ---------------------------------------------------------------------------

/** The doc rewrite pack: read once, keep-list, restructure, rewrite, compare, log. */
export const writingDocRewritePack: DriveGoalPack = {
  id: "writing-doc-rewrite",
  name: "Doc Rewrite",
  goalClass: "doc-rewrite",
  purpose:
    "Rewrite a document to a stated aim: read the original once, list what must survive, restructure, rewrite, compare side by side for meaning drift, and log every change with a reason.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The rewrite exists at the path the plan names.",
      params: { path: "{rewrite-path}" },
    },
    {
      kind: "file-contains",
      description: "The rewrite keeps every item on the keep-list from the plan.",
      params: { path: "{rewrite-path}", needle: "{keep-item}" },
    },
    {
      kind: "count-reaches",
      description: "The change log covers every structural move, not just the wording.",
      params: { target: "{change-count}" },
    },
    {
      kind: "custom-check",
      description: "A side-by-side read finds no new claims: the rewrite says nothing the original did not.",
      params: { check: "no new claims versus the original" },
    },
  ],
  stepTemplates: [
    { title: "Read the original once", why: "One full read before touching anything; the aim is understood on the whole, not the first paragraph." },
    { title: "List what must survive", why: "Facts, names, numbers, and promises the reader relies on; the keep-list is the no-drift contract." },
    { title: "Restructure on paper", why: "New order for the sections, drawn before rewriting, so the move is deliberate." },
    { title: "Rewrite", why: "New words under the new structure, keep-list pinned beside the draft." },
    { title: "Compare side by side", why: "Original and rewrite read together; any claim appearing on one side only gets fixed or flagged." },
    { title: "Log the changes", why: "One line per move with its reason; the log is the receipt's spine." },
  ],
  preferTactics: ["reverse-the-order", "verify-a-slice", "rest-and-reread"],
  notes: [
    "The keep-list is written before the rewrite; a list made while writing drifts with the writing.",
    "No new claims is the hard line: if the rewrite needs a fact the original lacks, the session stops and asks.",
    "Matching the house voice is a rewrite aim only when the goal says so; otherwise the author's register survives.",
    "The comparison step is slow on purpose; it is the only pass that catches drift, and drift is the rewrite's main risk.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: editing pass.
// ---------------------------------------------------------------------------

/** The editing pass pack: whole read, structure pass, line pass, consistency pass, log. */
export const writingEditingPassPack: DriveGoalPack = {
  id: "writing-editing-pass",
  name: "Editing Pass",
  goalClass: "editing-pass",
  purpose:
    "Edit an existing draft without rewriting it: structure pass first, line pass second, consistency pass third, every edit logged with its reason, and the author's voice left standing.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The edit log exists at the path the plan names.",
      params: { path: "{log-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every logged edit carries the reason it was made.",
      params: { target: "{edit-count}" },
    },
    {
      kind: "custom-check",
      description: "No meaning drift: each edit fixes how something is said, not what is said.",
      params: { check: "edits fix how, not what" },
    },
    {
      kind: "text-matches",
      description: "The piece passes the consistency checks the plan lists: spelled names, number formats, tense.",
      params: { pattern: "{consistency-pattern}" },
    },
  ],
  stepTemplates: [
    { title: "Read the whole piece", why: "The entire draft before any edit; the first read decides what kind of problems it has." },
    { title: "Structure pass", why: "Order, gaps, and repeats; moved paragraphs fix what line edits only decorate." },
    { title: "Line pass", why: "One line at a time: dead words, broken parallels, sentences that say two things." },
    { title: "Consistency pass", why: "Names, numbers, tense, terms; the same thing called the same way everywhere." },
    { title: "Log every edit", why: "The edit and the reason, one line each, so the author can accept or reject with the context intact." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "rest-and-reread"],
  notes: [
    "Three passes, in that order: structure edits undo line edits, so the order is not a preference.",
    "The log exists so the author stays the decider; an edit without a reason is a demand, and demands get rejected on principle.",
    "Voice is evidence: if a line edit would make the author sound like someone else, the edit is wrong and gets dropped.",
    "The editing pack never adds content; a gap that needs new writing is reported, and adding it is a new goal.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: translation-lite.
// ---------------------------------------------------------------------------

/** The translation-lite pack: glossary first, section by section, terms backchecked. */
export const writingTranslationLitePack: DriveGoalPack = {
  id: "writing-translation-lite",
  name: "Translation Lite",
  goalClass: "translation-lite",
  purpose:
    "Carry a text into another language for understanding, not publication: build the glossary first, translate section by section, backcheck terms against the glossary, and flag every ambiguity instead of guessing.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The translation exists at the path the plan names.",
      params: { path: "{translation-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every section of the source has its translated counterpart.",
      params: { target: "{section-count}" },
    },
    {
      kind: "file-contains",
      description: "The glossary exists in the output and every glossary term appears as the glossary chose.",
      params: { path: "{translation-path}", needle: "{glossary-heading}" },
    },
    {
      kind: "custom-check",
      description: "Names, numbers, and code blocks pass through untouched, and every ambiguity carries a flag note.",
      params: { check: "names, numbers, code untouched; ambiguities flagged" },
    },
  ],
  stepTemplates: [
    { title: "Build the glossary first", why: "The recurring terms and their chosen renderings, fixed before any prose, so the same word is the same word everywhere." },
    { title: "Translate section by section", why: "One section per move, in source order, glossary pinned beside it." },
    { title: "Backcheck the terms", why: "Every glossary term checked in place; drift between sections is the classic translation failure." },
    { title: "Flag the ambiguities", why: "Sentences the source leaves unclear get a flag note, not a guessed rendering." },
    { title: "Deliver with notes", why: "The translation plus the glossary plus the flag list, at the named path." },
  ],
  preferTactics: ["dry-run-first", "batch-by-kind", "rest-and-reread"],
  notes: [
    "Translation-lite is for understanding: idioms get plain renderings and a note, not clever equivalents.",
    "The glossary is built first because term drift is invisible while writing and expensive to find after.",
    "Code blocks, commands, and identifiers never translate; the flag note goes where the source text does.",
    "This pack does not produce publishable copy and says so in the receipt; publication needs a human translator and the pack names that.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: summary pack.
// ---------------------------------------------------------------------------

/** The summary pack pack: one line and three points per source, assembled, verified against sources. */
export const writingSummaryPackPack: DriveGoalPack = {
  id: "writing-summary-pack",
  name: "Summary Pack",
  goalClass: "summary-pack",
  purpose:
    "Summarize a set of sources into one pack: skim in order, one line per source, three points per source, assembled to the named path, and verified line by line against what the sources actually say.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The summary pack exists at the path the plan names.",
      params: { path: "{pack-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every source in the plan's list has its summary entry.",
      params: { target: "{source-count}" },
    },
    {
      kind: "file-contains",
      description: "Each entry quotes the source's key line, so the summary is anchored to text.",
      params: { path: "{pack-path}", needle: "{key-line-heading}" },
    },
    {
      kind: "custom-check",
      description: "No fact in any summary is absent from its source; the verification pass checks entry by entry.",
      params: { check: "no summary fact absent from its source" },
    },
  ],
  stepTemplates: [
    { title: "Skim the sources in order", why: "Every source read whole-but-fast, in the plan's order, before writing anything." },
    { title: "One line per source", why: "The source's point in one sentence; the line that survives is the summary's spine." },
    { title: "Three points per source", why: "The three things worth carrying, no more; a summary with ten points is the source again." },
    { title: "Assemble the pack", why: "Entries in the plan's order, each with its one line, its three points, and its key quoted line." },
    { title: "Verify against the sources", why: "Entry by entry, summary fact to source text; a fact with no source goes or gets flagged." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "verify-a-slice"],
  notes: [
    "The key quoted line is the anchor: it proves the entry came from the source, not from memory of it.",
    "Three points is a cap, not a quota; a thin source gets one point and the pack says so.",
    "The verification pass reads sources, not the summary to itself; self-verification is how drift survives.",
    "Sources that say nothing useful are listed as skipped with one line on why; silence about a source is not honesty.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: outline to draft.
// ---------------------------------------------------------------------------

/** The outline-to-draft pack: outline frozen, headings expanded in order, nothing invented unflagged. */
export const writingOutlineToDraftPack: DriveGoalPack = {
  id: "writing-outline-to-draft",
  name: "Outline to Draft",
  goalClass: "outline-to-draft",
  purpose:
    "Expand a user's outline into a full draft: the outline frozen as the contract, every heading expanded in order, nothing added beyond it without a flagged note, and the thin headings filled rather than padded.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The draft exists at the path the plan names.",
      params: { path: "{draft-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every heading in the frozen outline is expanded in the draft.",
      params: { target: "{heading-count}" },
    },
    {
      kind: "custom-check",
      description: "Nothing beyond the outline appears without a flagged note naming where and why.",
      params: { check: "out-of-outline additions flagged" },
    },
    {
      kind: "count-reaches",
      description: "Every heading meets the minimum length the plan set, filled rather than padded.",
      params: { target: "{min-heading-length}" },
    },
  ],
  stepTemplates: [
    { title: "Freeze the outline", why: "The user's headings, verbatim and in order; the outline is the contract the draft answers to." },
    { title: "Expand heading by heading", why: "One heading per move, in order; expansion is drafting, not restructuring." },
    { title: "Fill the thin ones", why: "Headings that expanded to two sentences get substance or a flagged question, never padding." },
    { title: "Prune the drift", why: "Anything the draft grew beyond the outline gets cut or flagged; the contract decides." },
    { title: "Final pass", why: "One read for flow, one check of the flags, then the criteria run." },
  ],
  preferTactics: ["shrink-the-step", "dry-run-first", "rest-and-reread"],
  notes: [
    "The outline is the user's thinking, not a suggestion; the draft's job is to give it prose, not opinions about order.",
    "Flagged additions are the honesty mechanism: the reader sees exactly what the session added beyond the contract.",
    "Padding is the failure mode of this pack; a thin heading is a question for the user, and the question beats three weak sentences.",
    "The final pass checks flags first; an unflagged addition in a shipped draft is a broken contract, not a stylistic miss.",
  ],
};

// ---------------------------------------------------------------------------
// Family helpers (pure).
// ---------------------------------------------------------------------------

/** All writing packs, in table order. */
export const writingGoalPacks: readonly DriveGoalPack[] = [
  writingLongDraftPack,
  writingDocRewritePack,
  writingEditingPassPack,
  writingTranslationLitePack,
  writingSummaryPackPack,
  writingOutlineToDraftPack,
];

/** Fetch one writing pack by id. Pure. */
export function writingPackById(id: string): DriveGoalPack | undefined {
  return writingGoalPacks.find((pack) => pack.id === id);
}

/** The criterion kinds one pack uses, in first-appearance order, deduplicated. Pure. */
export function writingKindsInPack(pack: DriveGoalPack): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const template of pack.criteriaTemplates) {
    if (!out.includes(template.kind)) {
      out.push(template.kind);
    }
  }
  return out;
}

/** Writing packs that carry at least one template of the given kind, in table order. Pure. */
export function writingPacksForKind(kind: CriterionKindValue): readonly DriveGoalPack[] {
  return writingGoalPacks.filter((pack) => pack.criteriaTemplates.some((template) => template.kind === kind));
}

/** One-line summary of a pack: id, criterion count, kind count, step count. Pure. */
export function summarizeWritingPack(pack: DriveGoalPack): string {
  const kinds = writingKindsInPack(pack).length;
  return `${pack.id} — ${pack.criteriaTemplates.length} criteria across ${kinds} kinds, ${pack.stepTemplates.length} steps.`;
}

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked pack fit: a goal line, the pack it lands on, and why. */
export interface WritingPackFitExample {
  readonly goalLine: string;
  readonly packId: string;
  readonly fits: boolean;
  readonly why: string;
}

/** Worked pack-fit examples, fits and near-misses, each annotated. */
export const writingPackFitExamples: readonly WritingPackFitExample[] = [
  {
    goalLine: "write the field guide draft until every section on the outline has its words",
    packId: "writing-long-draft",
    fits: true,
    why: "A long piece with a section bar; outline freeze and word budgets fit directly.",
  },
  {
    goalLine: "rewrite the api readme so a newcomer can install it in five minutes",
    packId: "writing-doc-rewrite",
    fits: true,
    why: "An existing doc with an aim; keep-list and no-new-claims keep the facts while the words change.",
  },
  {
    goalLine: "edit my essay draft without changing what i said",
    packId: "writing-editing-pass",
    fits: true,
    why: "The goal states the editing law itself; three passes and the edit log are the whole shape.",
  },
  {
    goalLine: "translate the manual into portuguese so the team can follow it",
    packId: "writing-translation-lite",
    fits: true,
    why: "Understanding over publication; glossary-first and the flag list fit as-is.",
  },
  {
    goalLine: "summarize the ten podcasts i saved this month into one file",
    packId: "writing-summary-pack",
    fits: true,
    why: "Sources in, one pack out; one line and three points per source is the shape.",
  },
  {
    goalLine: "expand my outline for the talk into a full script",
    packId: "writing-outline-to-draft",
    fits: true,
    why: "The outline is the contract; heading-by-heading expansion with flagged additions is exactly this pack.",
  },
  {
    goalLine: "invent a better name for the product",
    packId: "none",
    fits: false,
    why: "A naming decision, not a writing run; no criteria here can check taste, so the honest answer is the decision flow, not a pack.",
  },
];

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Count of writing packs, derived from the table. */
export const writingPackCount: number = writingGoalPacks.length;

/** Count of criteria templates across all writing packs. Pure-derived. */
export const writingCriteriaTemplateCount: number = writingGoalPacks.reduce(
  (total, pack) => total + pack.criteriaTemplates.length,
  0,
);

/** Count of step templates across all writing packs. Pure-derived. */
export const writingStepTemplateCount: number = writingGoalPacks.reduce(
  (total, pack) => total + pack.stepTemplates.length,
  0,
);

/** Count of worked pack-fit examples, derived from the table. */
export const writingPackFitExampleCount: number = writingPackFitExamples.length;
