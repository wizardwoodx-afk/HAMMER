/**
 * ----------------------------------------------------------------------------
 *
 * Six goal packs for research-class runs: claim verification, literature
 * sweeps, competitor scans, fact packs, source audits, and weekly digests.
 * The loop verifies what it can check; the user reads what it found.
 *
 */

import type { CriterionKindValue, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this family. */
export const researchPacksName: string = "Research Goal Packs";

/** What this family exists to do, in one real sentence. */
export const researchPacksPurpose: string =
  "The research packs give finding-things goals a starting plan: the criteria that make a result checkable, the steps that class of search usually takes, and the honesty rules the report follows.";

/** How packs relate to a session. */
export const researchPackDesignNote: string =
  "A pack is a template, not a plan. The planner fits the templates to the stated question and drops the rest; the question stays in the user's words, and the pack supplies the discipline.";

/** Where fetching happens. */
export const researchFetchNote: string =
  "Every fetch in a research run goes through the lens gates at verify time; the packs only record urls and counts. Nothing leaves the machine without the user's explicit, per-action say-so.";

/** How to read the criteria templates. */
export const researchCriteriaTemplateNote: string =
  "Criteria templates are kinds with params: url-loads takes a url, count-reaches takes a target, file-contains takes a path and a needle, and custom-check keeps the check verbatim for the custom compiler. Placeholder params in braces get filled from the goal line or the first inventory step.";

/** How to read the step templates. */
export const researchStepTemplateNote: string =
  "Step templates run in the order that class of search usually works. Screening comes before synthesis in every pack, because synthesis built on unscreened sources is just confident guessing.";

/** How to read the preferred tactics. */
export const researchTacticNote: string =
  "Preferred tactic ids reference the tactics family registry: shrink-the-step, swap-the-angle, verify-a-slice, bisect-the-input, reverse-the-order, read-the-error-first, repro-before-fix, dry-run-first, batch-by-kind, timebox-and-switch, rest-and-reread, ask-one-question. A pack names preferences; the tactics family owns the definitions.";

/** The honesty clause for this family. */
export const researchHonestyNote: string =
  "Research sessions report dates, sources, and gaps in the same breath. 'I don't know' is a valid finding, written plainly; a blank is never padded with a guess.";

/** Why six packs and not more. */
export const researchPackCountNote: string =
  "Six covers the research work that repeats: checking one claim, sweeping a field, scanning competitors, assembling facts, auditing sources, and summarizing a week. A question that mixes these starts from the nearest pack and says what was dropped.";

// ---------------------------------------------------------------------------
// Pack: claim verification.
// ---------------------------------------------------------------------------

/** The claim verification pack: one claim, sources, dates, and a verdict that names its basis. */
export const researchClaimVerificationPack: DriveGoalPack = {
  id: "research-claim-check",
  name: "Claim Verification",
  goalClass: "claim-verification",
  purpose:
    "Take one stated claim to a verdict: find the primary source, check dates and context, cross-check independent sources, and report confirmed, disputed, or unproven with the quote that decided it.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The claim is checked against the number of independent sources the plan set.",
      params: { target: "{source-count}" },
    },
    {
      kind: "url-loads",
      description: "The primary source named in the plan loads through the lens gate.",
      params: { url: "{primary-url}" },
    },
    {
      kind: "text-matches",
      description: "The supporting quote is found in the source text, not paraphrased into existence.",
      params: { pattern: "{quote-pattern}" },
    },
    {
      kind: "custom-check",
      description: "The verdict states confirmed, disputed, or unproven, with each source's date attached.",
      params: { check: "verdict names confirmed, disputed, or unproven with dates" },
    },
  ],
  stepTemplates: [
    { title: "Restate the claim exactly", why: "The claim in one sentence, verbatim; a loosened claim is a different claim, and verifying the wrong one helps no one." },
    { title: "Find the primary source", why: "The origin of the claim, not the loudest repeat of it." },
    { title: "Check dates and context", why: "When it was said, about what, and whether the context still holds." },
    { title: "Cross-check independently", why: "Sources that do not share a lineage; a count target the plan sets before searching starts." },
    { title: "Write the verdict", why: "Confirmed, disputed, or unproven, with the deciding quote and each source's date." },
  ],
  preferTactics: ["verify-a-slice", "reverse-the-order", "ask-one-question"],
  notes: [
    "Unproven is a real verdict, not a failure: the report says what was searched and what it found.",
    "The quote criterion exists because paraphrase drift is how claims mutate; the exact wording is the evidence.",
    "If the primary source is behind a gate the user has not approved, the session stops at BLOCKED with the url named.",
    "One independent source is a lead, not a confirmation; the count target exists so the loop cannot stop at the first hit.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: literature sweep.
// ---------------------------------------------------------------------------

/** The literature sweep pack: define, search, screen, extract, synthesize, cite. */
export const researchLiteratureSweepPack: DriveGoalPack = {
  id: "research-lit-sweep",
  name: "Literature Sweep",
  goalClass: "literature-sweep",
  purpose:
    "Sweep a field for a stated question: search passes by keyword families, screen by a written relevance rule, extract per-source notes, synthesize themes, and end with a dated bibliography.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The screened source list reaches the count the plan set.",
      params: { target: "{screen-count}" },
    },
    {
      kind: "file-exists",
      description: "The sweep document exists at the path the plan names.",
      params: { path: "{sweep-path}" },
    },
    {
      kind: "file-contains",
      description: "The bibliography carries every screened source with its date.",
      params: { path: "{sweep-path}", needle: "{bibliography-heading}" },
    },
    {
      kind: "custom-check",
      description: "Every cited source was read past its abstract before it entered the synthesis.",
      params: { check: "cited sources read past the abstract" },
    },
  ],
  stepTemplates: [
    { title: "Define the question in one line", why: "The question verbatim from the goal; a sweep without a fixed question collects everything and answers nothing." },
    { title: "Run search passes by keyword family", why: "Families of terms, one pass each, so a synonym gap cannot hide a whole branch of work." },
    { title: "Screen by the relevance rule", why: "One written rule, applied to every hit; the rule is decided before the hits, not after." },
    { title: "Extract per-source notes", why: "Findings, method, and date per source, in one place, before any synthesis." },
    { title: "Synthesize the themes", why: "What the sources agree on, where they split, and what nobody studied." },
    { title: "Write the bibliography", why: "Every screened source, dated, including the ones that did not make the synthesis." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "timebox-and-switch"],
  notes: [
    "The relevance rule is written before searching; a rule written after seeing the hits is a filter tuned to a conclusion.",
    "Sources screened out stay in the bibliography with the reason, so the cut is visible and arguable.",
    "Theme sections cite per sentence; a claim with no citation is a hypothesis and gets labeled one.",
    "The count target is a floor for coverage, not a quota for padding; a thin field reports thin honestly.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: competitor scan.
// ---------------------------------------------------------------------------

/** The competitor scan pack: list the field, fill a dated matrix, read the gaps. */
export const researchCompetitorScanPack: DriveGoalPack = {
  id: "research-competitor-scan",
  name: "Competitor Scan",
  goalClass: "competitor-scan",
  purpose:
    "Scan a named field: list the players, pick the comparison axes, fill a matrix with sourced and dated cells, and report where the gaps and the crowding are.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The comparison matrix exists at the path the plan names.",
      params: { path: "{matrix-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every competitor on the plan's list has a filled row.",
      params: { target: "{competitor-count}" },
    },
    {
      kind: "url-loads",
      description: "Each pricing or product page cited in the matrix loads through the lens gate.",
      params: { url: "{pricing-url}" },
    },
    {
      kind: "custom-check",
      description: "Every filled cell carries a source and a date; empty cells say unknown, not blank.",
      params: { check: "cells carry source and date, empties say unknown" },
    },
  ],
  stepTemplates: [
    { title: "List the field", why: "The players the goal names plus the ones the first pass surfaces; the list is the row count target." },
    { title: "Pick the axes", why: "The few dimensions that decide the question; five axes done right beats twenty done once." },
    { title: "Fill per competitor", why: "One row at a time, each cell sourced and dated as it is filled." },
    { title: "Mark the unknowns", why: "Cells with no good source say unknown; a guessed cell poisons the column it sits in." },
    { title: "Write the takeaways", why: "Where the field crowds, where the gaps are, and which gaps matter to the goal." },
  ],
  preferTactics: ["batch-by-kind", "verify-a-slice", "swap-the-angle"],
  notes: [
    "Axes come from the goal, not from habit; a pricing question does not need a tech-stack axis.",
    "Public pages only; nothing behind a login the user has not approved, and never a signed-in account without say-so.",
    "Prices change; every price cell carries its date so the matrix ages visibly instead of silently wrong.",
    "Takeaways cite rows, not vibes; 'most of the field' names which rows.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: fact pack build.
// ---------------------------------------------------------------------------

/** The fact pack build pack: questions in, dated and sourced facts out, unknowns labeled. */
export const researchFactPackPack: DriveGoalPack = {
  id: "research-fact-pack",
  name: "Fact Pack Build",
  goalClass: "fact-pack-build",
  purpose:
    "Assemble a pack of facts for a stated topic: collect the questions, gather candidate answers, date and source each fact, mark the unknowns plainly, and write the pack to the named path.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The fact pack exists at the path the plan names.",
      params: { path: "{pack-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every fact in the pack carries a source line and a date.",
      params: { target: "{fact-count}" },
    },
    {
      kind: "file-contains",
      description: "The pack carries an unknowns section listing what could not be established.",
      params: { path: "{pack-path}", needle: "{unknowns-heading}" },
    },
    {
      kind: "custom-check",
      description: "Each fact is either sourced and dated or moved to unknowns; nothing sits in between.",
      params: { check: "every fact sourced and dated, or in unknowns" },
    },
  ],
  stepTemplates: [
    { title: "Collect the questions", why: "What the user needs established, as a list; the pack answers questions, not moods." },
    { title: "Gather candidates", why: "Possible answers with their sources, gathered fast and loose before the discipline pass." },
    { title: "Date and source each fact", why: "One source line and one date per fact, or the fact moves to unknowns." },
    { title: "Mark the unknowns", why: "What could not be established, with what was tried; unknowns are findings too." },
    { title: "Assemble the pack", why: "Facts in the question order the user asked, unknowns at the end, pack written to the path." },
  ],
  preferTactics: ["batch-by-kind", "verify-a-slice", "rest-and-reread"],
  notes: [
    "A fact with two disagreeing sources goes to unknowns with both sources listed; the audit pack handles the deeper dig.",
    "Dates matter even for stable facts; a pack assembled in one sitting dates itself as a whole and per fact.",
    "The pack is written to the named path and nowhere else; copies of findings do not leave the machine without the user's say-so.",
    "Numbers get units and periods; a fact that says 'grown' without a number is not a fact yet.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: source audit.
// ---------------------------------------------------------------------------

/** The source audit pack: inventory, authorship, independence, conflicts, report. */
export const researchSourceAuditPack: DriveGoalPack = {
  id: "research-source-audit",
  name: "Source Audit",
  goalClass: "source-audit",
  purpose:
    "Audit a set of sources a run or report leans on: check authorship and dates, check independence, list conflicts between sources instead of resolving them silently, and write the audit sheet.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "Every source in the inventory is audited.",
      params: { target: "{source-count}" },
    },
    {
      kind: "file-exists",
      description: "The audit sheet exists at the path the plan names.",
      params: { path: "{audit-path}" },
    },
    {
      kind: "text-matches",
      description: "Every audit entry carries a rating tag from the plan's scale.",
      params: { pattern: "{rating-pattern}" },
    },
    {
      kind: "custom-check",
      description: "Conflicts between sources are listed with both sides quoted, not averaged away.",
      params: { check: "conflicts listed with both sides" },
    },
  ],
  stepTemplates: [
    { title: "Inventory the sources", why: "Everything the run or report leans on, listed before any judging; the list is the count target." },
    { title: "Check authorship and date", why: "Who wrote it, when, and what they have at stake; the entry keeps the answer in one line." },
    { title: "Check independence", why: "Which sources share a lineage; two articles citing one press release are one source." },
    { title: "Flag the conflicts", why: "Where sources disagree, both sides quoted; resolution belongs to the user, not the auditor." },
    { title: "Write the audit sheet", why: "One line per source with its rating, its date, and its conflicts, at the named path." },
  ],
  preferTactics: ["batch-by-kind", "reverse-the-order", "swap-the-angle"],
  notes: [
    "Ratings come from the plan's scale, written down before auditing starts; a scale invented mid-audit drifts.",
    "Independence findings change downstream counts: collapsing shared-lineage sources is reported, not done silently.",
    "The audit judges sources, not conclusions; whether a claim is true is the claim-verification pack's job.",
    "An audit that finds no conflicts says so in one line; a clean sheet is a result.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: weekly digest build.
// ---------------------------------------------------------------------------

/** The weekly digest build pack: gather the week, rank, cut to the cap, write the why. */
export const researchWeeklyDigestPack: DriveGoalPack = {
  id: "research-weekly-digest",
  name: "Weekly Digest Build",
  goalClass: "weekly-digest-build",
  purpose:
    "Build the week's digest for a stated scope: gather candidates, rank them, cut to the item cap, write one line per item saying why it made the cut, and write the dated digest to the named path.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The digest exists at the path the plan names.",
      params: { path: "{digest-path}" },
    },
    {
      kind: "count-reaches",
      description: "The digest holds the item cap the plan set, no more.",
      params: { target: "{item-cap}" },
    },
    {
      kind: "url-loads",
      description: "Each top item's link loads through the lens gate at verify time.",
      params: { url: "{top-item-url}" },
    },
    {
      kind: "custom-check",
      description: "Every item carries one line saying why it made the cut, in plain words.",
      params: { check: "every item states why it made the cut" },
    },
  ],
  stepTemplates: [
    { title: "Gather the week's candidates", why: "Everything in scope from the period, collected before ranking so nothing wins by arriving late." },
    { title: "Rank against the scope", why: "The goal's scope decides the order; ranking criteria are written down before the ranking." },
    { title: "Cut to the cap", why: "The cap is a discipline, not a suggestion; the cuts are listed so the reader can ask for one back." },
    { title: "Write the why lines", why: "One line per item, plain words, no adjectives doing the work of a fact." },
    { title: "Assemble and date the digest", why: "Dated at the top, itemized below, written to the named path." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "timebox-and-switch"],
  notes: [
    "The cap exists because a digest that keeps everything is just the week, longer.",
    "Cut items stay listed in the pack's tail; 'not included' is one line each, so the cut is reviewable.",
    "The digest dates every item with its original date, not the build date; a week-old item is labeled week-old.",
    "If the week was thin, the digest says so; six real items beat ten padded ones and the pack says which it is.",
  ],
};

// ---------------------------------------------------------------------------
// Family helpers (pure).
// ---------------------------------------------------------------------------

/** All research packs, in table order. */
export const researchGoalPacks: readonly DriveGoalPack[] = [
  researchClaimVerificationPack,
  researchLiteratureSweepPack,
  researchCompetitorScanPack,
  researchFactPackPack,
  researchSourceAuditPack,
  researchWeeklyDigestPack,
];

/** Fetch one research pack by id. Pure. */
export function researchPackById(id: string): DriveGoalPack | undefined {
  return researchGoalPacks.find((pack) => pack.id === id);
}

/** The criterion kinds one pack uses, in first-appearance order, deduplicated. Pure. */
export function researchKindsInPack(pack: DriveGoalPack): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const template of pack.criteriaTemplates) {
    if (!out.includes(template.kind)) {
      out.push(template.kind);
    }
  }
  return out;
}

/** Research packs that carry at least one template of the given kind, in table order. Pure. */
export function researchPacksForKind(kind: CriterionKindValue): readonly DriveGoalPack[] {
  return researchGoalPacks.filter((pack) => pack.criteriaTemplates.some((template) => template.kind === kind));
}

/** One-line summary of a pack: id, criterion count, kind count, step count. Pure. */
export function summarizeResearchPack(pack: DriveGoalPack): string {
  const kinds = researchKindsInPack(pack).length;
  return `${pack.id} — ${pack.criteriaTemplates.length} criteria across ${kinds} kinds, ${pack.stepTemplates.length} steps.`;
}

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked pack fit: a goal line, the pack it lands on, and why. */
export interface ResearchPackFitExample {
  readonly goalLine: string;
  readonly packId: string;
  readonly fits: boolean;
  readonly why: string;
}

/** Worked pack-fit examples, fits and near-misses, each annotated. */
export const researchPackFitExamples: readonly ResearchPackFitExample[] = [
  {
    goalLine: "verify the claim that the beta shipped in march until two independent sources agree",
    packId: "research-claim-check",
    fits: true,
    why: "One claim, an independence bar in the goal line itself; the count target fills from it.",
  },
  {
    goalLine: "sweep what is known about local-first sync until the bibliography passes twenty sources",
    packId: "research-lit-sweep",
    fits: true,
    why: "A field, not a fact; the sweep's screen-then-synthesize order fits, and the count target reads straight from the goal.",
  },
  {
    goalLine: "scan the note-taking field's pricing when the matrix has five filled rows",
    packId: "research-competitor-scan",
    fits: true,
    why: "A field with axes and rows; the matrix and dated price cells are the pack's whole shape.",
  },
  {
    goalLine: "build a fact pack on the apartment's utility costs until every fact has a date",
    packId: "research-fact-pack",
    fits: true,
    why: "Questions to answers; the sourced-and-dated criterion is the goal line restated.",
  },
  {
    goalLine: "audit the sources behind the march memo",
    packId: "research-source-audit",
    fits: true,
    why: "Sources already exist and need judging; the audit sheet and conflict list fit as-is.",
  },
  {
    goalLine: "build this week's digest of engine news by friday",
    packId: "research-weekly-digest",
    fits: true,
    why: "A period, a scope, a cap; the digest pack is the whole shape.",
  },
  {
    goalLine: "fix the login crash",
    packId: "none",
    fits: false,
    why: "A build goal wearing research clothes; it belongs to the bug hunt pack, and the research packs would produce sources where a repro belongs.",
  },
];

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Count of research packs, derived from the table. */
export const researchPackCount: number = researchGoalPacks.length;

/** Count of criteria templates across all research packs. Pure-derived. */
export const researchCriteriaTemplateCount: number = researchGoalPacks.reduce(
  (total, pack) => total + pack.criteriaTemplates.length,
  0,
);

/** Count of step templates across all research packs. Pure-derived. */
export const researchStepTemplateCount: number = researchGoalPacks.reduce(
  (total, pack) => total + pack.stepTemplates.length,
  0,
);

/** Count of worked pack-fit examples, derived from the table. */
export const researchPackFitExampleCount: number = researchPackFitExamples.length;
