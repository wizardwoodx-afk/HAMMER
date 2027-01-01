/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind for judgments no automatic check can make. The
 * verifier never passes inside the loop; it says so, plainly, every time, and
 * hands the real verdict to the integration layer.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const customCheckName: string = "Custom Check";

/** What this kind verifies, in one sentence. */
export const customCheckPurpose: string = "Stands in for a judgment no automatic check can make, stays unsatisfied inside the loop, and records who or what must deliver the verdict.";

/** Operator note. */
export const customCheckNote: string = "Honesty is the feature. A custom check never reports a pass it did not earn; the loop treats it as an open question until the wired fn answers.";

/** Where verification looks first, in prose. */
export const customCheckVerifyOrder: string = "Nowhere beyond its own params. This kind reads no transcript, no fs, no lens record; its verdict lives outside the loop.";

/** How this kind usually mis-fires, in prose. */
export const customCheckFailureMode: string = "The usual mistake is treating the unsatisfied verdict as a stall to retry. Retrying a custom check changes nothing; the verdict arrives through the wired fn or the user, not through attempts.";

/** How the loop should escalate against this kind, in prose. */
export const customCheckStallBehavior: string = "Ask once, clearly, then hold. The criterion is a handoff, not a task the loop can grind through; repeated asks read as pressure.";

/** Id note for criteria built from this kind. */
export const customCheckIdNote: string = "Criteria built from this kind get ids like c-custom-check-9, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const customCheckCriterionForm: string = "custom-check :: <description> :: fn-id=\"<id>\"; note=\"<context>\"";

// ---------------------------------------------------------------------------
// Honesty line.
// ---------------------------------------------------------------------------

/** The one sentence every verdict from this kind carries. */
export const customCheckHonestyLine: string = "custom checks verify outside the loop; wire the check fn at integration.";

/** The reason the loop cannot finish this kind on its own. */
export const customCheckRefusalLine: string = "The loop has no fn to call and no authority to speak for the user, so it holds the criterion open instead of guessing.";

/** Openness note: what the loop may do while the verdict is owed. */
export const customCheckOpenNote: string = "While a custom check stays open, the loop may finish every other criterion; the goal cannot reach DONE, and the stall report says which judgment is owed.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface CustomCheckParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const customCheckParamEntries: readonly CustomCheckParamEntry[] = [
  {
    key: "fn-id",
    required: true,
    meaning: "The id of the check fn the integration layer wires, from the known fn catalog.",
    defaultValue: "",
  },
  {
    key: "note",
    required: false,
    meaning: "Context the check fn or the user needs: what to look at, and what an answer changes.",
    defaultValue: "",
  },
];

// ---------------------------------------------------------------------------
// Known fn catalog.
// ---------------------------------------------------------------------------

/** One check fn the integration layer may wire for this kind. */
export interface CustomCheckFnEntry {
  readonly id: string;
  readonly meaning: string;
  readonly wiring: string;
}

/** Known fn ids, with what each one must supply when wired. */
export const customCheckFnEntries: readonly CustomCheckFnEntry[] = [
  {
    id: "user-approval",
    meaning: "The user must approve an action before the goal may continue.",
    wiring: "The integration fn reads the approval ledger and answers true only after the user typed the confirmation phrase.",
  },
  {
    id: "manual-review",
    meaning: "A person must read the artifact and judge it fit.",
    wiring: "The integration fn opens the review prompt with the artifact path and awaits a yes, a no, or a change request.",
  },
  {
    id: "screenshot-diff",
    meaning: "A capture of the current window must match the agreed baseline.",
    wiring: "The integration fn takes the capture, runs the diff against the baseline image, and answers with the mismatch count.",
  },
  {
    id: "pixel-close",
    meaning: "Two visual states must agree within a pixel tolerance.",
    wiring: "The integration fn computes the pixel distance and compares it against the tolerance recorded in the note.",
  },
  {
    id: "external-webhook",
    meaning: "An outside system must call back to say the work landed.",
    wiring: "The integration fn polls the local webhook ledger for an entry matching the id recorded in the note.",
  },
  {
    id: "timed-settle",
    meaning: "An action must sit untouched long enough to count as settled.",
    wiring: "The integration fn compares the settle deadline recorded in the note against the caller's now stamp.",
  },
];

/** Known fn id strings, in catalog order. */
export const customCheckKnownFnIds: readonly string[] =
  customCheckFnEntries.map((entry) => entry.id);

/** Detail lines are clipped to this many characters. */
export const customCheckMaxDetailLength: number = 280;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function customCheckClipDetail(detail: string): string {
  return detail.length <= customCheckMaxDetailLength
    ? detail
    : detail.slice(0, customCheckMaxDetailLength - 1) + "…";
}

/** Normalize a fn-id param: trim and lowercase, so catalogs compare fairly. */
export function customCheckNormalizeFnId(raw: string): string {
  return raw.trim().toLowerCase();
}

/** The catalog entry for one fn id, or null when the id is unknown. */
export function customCheckFnEntryById(id: string): CustomCheckFnEntry | null {
  const normalized = customCheckNormalizeFnId(id);
  const entry = customCheckFnEntries.find((candidate) => candidate.id === normalized);
  return entry ?? null;
}

/** A handoff record the integration layer fills with a real verdict. */
export interface CustomCheckHandoff {
  readonly fnId: string;
  readonly fnKnown: boolean;
  readonly note: string;
  readonly askedAt: number;
  readonly verifyOutside: true;
}

/** Build the handoff record for one criterion's params. Pure. */
export function customCheckHandoff(params: Readonly<Record<string, string>>, now: number): CustomCheckHandoff {
  const fnId = customCheckNormalizeFnId(params["fn-id"] ?? "");
  return {
    fnId,
    fnKnown: customCheckFnEntryById(fnId) !== null,
    note: (params.note ?? "").trim(),
    askedAt: now,
    verifyOutside: true,
  };
}

/** One-line rendering of a handoff record, for receipts and the console. */
export function customCheckHandoffSummary(handoff: CustomCheckHandoff): string {
  const knownText = handoff.fnKnown ? "wired fn " : "unwired fn ";
  const noteText = handoff.note.length > 0 ? "; " + handoff.note : "";
  return "handoff to " + knownText + quote(handoff.fnId) + " asked at " + String(handoff.askedAt) + noteText;
}

/** The one question the loop may ask the user when this kind blocks a goal. */
export function customCheckAskTemplate(params: Readonly<Record<string, string>>): string {
  const fnId = customCheckNormalizeFnId(params["fn-id"] ?? "");
  const note = (params.note ?? "").trim();
  if (fnId.length === 0) {
    return "This goal carries a custom check with no fn id named, so nothing can deliver its verdict. Which check should the integration wire, or should the criterion change?";
  }
  const entry = customCheckFnEntryById(fnId);
  const subject = entry === null ? quote(fnId) : entry.meaning.charAt(0).toLowerCase() + entry.meaning.slice(1);
  if (note.length > 0) {
    return "The goal is holding on one judgment: " + subject + ". Context: " + note + ". Your call — answer and the loop continues.";
  }
  return "The goal is holding on one judgment: " + subject + ". Your call — answer and the loop continues.";
}

// ---------------------------------------------------------------------------
// Wiring notes.
// ---------------------------------------------------------------------------

/** What the integration layer must register before this kind can finish. */
export const customCheckWiringNotes: readonly string[] = [
  "Register one answerer per fn id: a pure fn from the handoff record to a yes or a no, with the evidence it used.",
  "Answerers run outside the tick; the loop only consumes the verdict they return.",
  "A missing answerer is a configuration error: surface it at integration time, not at verify time.",
  "Every verdict, yes or no, lands in the journal with the fn id and the evidence, so receipts stay honest.",
  "User-facing answerers never time out into a silent pass; an unanswered ask stays open until the user answers.",
];

// ---------------------------------------------------------------------------
// Answers.
// ---------------------------------------------------------------------------

/** The verdict record one wired fn returns, outside the tick. */
export interface CustomCheckAnswer {
  readonly fnId: string;
  readonly satisfied: boolean;
  /** The evidence the answerer used, in one line. */
  readonly evidence: string;
  readonly answeredAt: number;
}

/** True when an answer record is well-formed enough for the journal. */
export function customCheckAnswerIsValid(answer: CustomCheckAnswer): boolean {
  return customCheckNormalizeFnId(answer.fnId).length > 0
    && answer.evidence.trim().length > 0
    && Number.isFinite(answer.answeredAt);
}

/** A satisfied answer that names no evidence is refused by the journal. */
export function customCheckAnswerGate(answer: CustomCheckAnswer): string | null {
  if (!customCheckAnswerIsValid(answer)) {
    return "the answer record is incomplete: a fn id, one line of evidence, and a timestamp are all required.";
  }
  if (answer.satisfied && answer.evidence.trim().length < 8) {
    return "a satisfied answer must name its evidence in the record, not just claim a pass.";
  }
  return null;
}

/** One-line rendering of an answer record, for receipts and the console. */
export function customCheckAnswerSummary(answer: CustomCheckAnswer): string {
  const verdict = answer.satisfied ? "passed" : "not satisfied";
  return "fn " + quote(customCheckNormalizeFnId(answer.fnId)) + " " + verdict + " at " +
    String(answer.answeredAt) + ": " + answer.evidence.trim();
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Compile params into a verifier. Always unsatisfied, by design and by oath. */
export function customCheckVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const fnId = customCheckNormalizeFnId(params["fn-id"] ?? "");
  const note = (params.note ?? "").trim();
  const entry = customCheckFnEntryById(fnId);

  return (_ctx: CriterionContext): CriterionResult => {
    if (fnId.length === 0) {
      return {
        satisfied: false,
        detail: customCheckClipDetail(
          "param \"fn-id\" is missing or empty; " + customCheckHonestyLine
        ),
      };
    }
    if (entry !== null) {
      return {
        satisfied: false,
        detail: customCheckClipDetail(
          "custom check " + quote(fnId) + " stays open: " + entry.meaning + " " + customCheckHonestyLine +
          (note.length > 0 ? " note: " + note : "")
        ),
      };
    }
    return {
      satisfied: false,
      detail: customCheckClipDetail(
        "custom check " + quote(fnId) + " is not in the known fn catalog, so nothing is wired to answer it. " +
        customCheckHonestyLine + (note.length > 0 ? " note: " + note : "")
      ),
    };
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function customCheckDescribe(params: Readonly<Record<string, string>>): string {
  const fnId = customCheckNormalizeFnId(params["fn-id"] ?? "");
  const note = (params.note ?? "").trim();
  if (fnId.length === 0) {
    return "custom-check criterion with no fn-id param; the loop holds it open forever.";
  }
  const entry = customCheckFnEntryById(fnId);
  const shape = entry === null
    ? "stays open for an unwired fn " + quote(fnId)
    : "stays open until the wired fn " + quote(fnId) + " answers";
  return "criterion " + shape + (note.length > 0 ? "; " + note : "") + ". " + customCheckHonestyLine;
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function customCheckParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const fnId = customCheckNormalizeFnId(params["fn-id"] ?? "");
  const note = (params.note ?? "").trim();
  if (fnId.length > 0 && customCheckFnEntryById(fnId) === null) {
    warnings.push("fn-id " + quote(fnId) + " is not in the known catalog; wire it deliberately or pick a known id.");
  }
  if (note.length === 0) {
    warnings.push("no note given; the check fn and the user will see the bare criterion with no context.");
  }
  if (note.length > 0 && /pass|approved|done/i.test(note)) {
    warnings.push("the note reads like a verdict; a note carries context, and the verdict arrives through the wired fn.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface CustomCheckExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const customCheckExamples: readonly CustomCheckExample[] = [
  {
    goal: "Place the subscription order once the user has agreed to the price.",
    criterion: "custom-check :: the user approves the order total :: fn-id=\"user-approval\"; note=\"order total 14.90 per month\"",
    why: "Spending money is the user's call; no output or exit code can speak for them.",
  },
  {
    goal: "Confirm the redesigned screen reads as intended before shipping the theme.",
    criterion: "custom-check :: the screen reads right against the baseline :: fn-id=\"screenshot-diff\"; note=\"baseline shots/theme-main.png — judge layout, not every pixel\"",
    why: "Visual fit is a judgment; the wired diff fn supplies the evidence, a person supplies the verdict.",
  },
  {
    goal: "Wait for the partner system to confirm the exported batch landed.",
    criterion: "custom-check :: the partner system calls back for batch 42 :: fn-id=\"external-webhook\"; note=\"watch the ledger for batch-id 42\"",
    why: "The loop cannot see the other side's ledger; the wired fn polls it honestly or waits.",
  },
  {
    goal: "Let the reorganization settle before judging the new layout.",
    criterion: "custom-check :: the moved files sat untouched for an hour :: fn-id=\"timed-settle\"; note=\"settle deadline recorded at the move receipt\"",
    why: "Settling is a judgment about time and quiet; the wired fn compares the deadline against the caller's clock.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind stays open, in escalation order. */
export const customCheckStallHints: readonly string[] = [
  "Check the handoff record once: the fn id must be known and the note must carry what the fn needs.",
  "Ask the user the one question the criterion turns on, then hold; a second ask before an answer reads as pressure.",
  "Do not retry the criterion between asks; nothing inside the loop changes its verdict.",
  "If the fn id is unknown, propose a known id or record the wiring step as its own task.",
  "If every honest avenue is exhausted, mark the session blocked on this criterion and say exactly what is owed.",
];

/** Kinds that pair well with this one on the same step. */
export const customCheckCompanions: readonly string[] = [
  "command-succeeds",
  "file-exists",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const customCheckVerifyNotes: readonly string[] = [
  "Always unsatisfied: no param combination, ctx shape, or retry count can produce a pass inside the loop.",
  "The honesty line rides on every verdict, so no receipt can quote this kind as verified.",
  "The ctx parameter is deliberately unused; this kind reads nothing from the session.",
  "Unknown fn ids are named in the detail, so a mis-wired criterion shows its gap on the first verify.",
  "Handoff records are built from params and one now stamp, so they stay deterministic.",
  "Ask templates compose from params alone, so the BLOCKED question never drifts from the criterion.",
  "Answer gates refuse evidence-free passes, so a satisfied verdict always carries its why.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for judgments outside the loop. */
export const customCheckKind: DriveCriterionKind = {
  id: "custom-check" as CriterionKindValue,
  name: customCheckName,
  purpose: customCheckPurpose,
  note: customCheckNote,
  paramSpec: customCheckParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: customCheckVerifier,
  example: {
    goal: customCheckExamples[0].goal,
    criterion: customCheckExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function customCheckDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  knownFnIds: number;
  honestyLine: string;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "custom-check",
    name: customCheckName,
    params: customCheckParamEntries.length,
    requiredParams: customCheckParamEntries.filter((entry) => entry.required).length,
    knownFnIds: customCheckKnownFnIds.length,
    honestyLine: customCheckHonestyLine,
    examples: customCheckExamples.length,
    ready: customCheckParamEntries.some((entry) => entry.key === "fn-id" && entry.required)
      && customCheckKnownFnIds.length > 0
      && customCheckExamples.length > 0,
  };
}
