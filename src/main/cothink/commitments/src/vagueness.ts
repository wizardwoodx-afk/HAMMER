/**
 * The vagueness gate: the agent cannot create a commitment from vague
 * language without confirmation.
 *
 * "I'll send it soon" is not a promise the sentinel can watch — there is no
 * date, no concrete deliverable, and nothing to detect drift against. Vague
 * candidates are still recorded, but flagged unconfirmed: they produce no
 * drift alerts and do not count as commitments until the user confirms the
 * wording. Hedging vocabulary is a heuristic, deliberately conservative: a
 * false "vague" costs one confirmation click; a false "concrete" creates a
 * promise the user never made.
 */

export interface VaguenessVerdict {
  readonly concrete: boolean;
  readonly reasons: readonly string[];
}

/** Hedging vocabulary that dissolves a promise into an intention. */
const HEDGES: readonly string[] = [
  "sometime",
  "eventually",
  "maybe",
  "might",
  "probably",
  "if i can",
  "when i get a chance",
  "at some point",
  "if possible",
  "hopefully",
  "i'll try",
  "i will try",
  "let's see",
];

/** Temporal anchors that make a due time real enough to watch. */
const TEMPORAL = /(\b\d{4}-\d{2}-\d{2}\b)|(\b\d{1,2}:\d{2}\b)|(\b(mon|tues?|wed(nes)?|thurs?|fri|satur|sun)(day)?\b)|(\b(next|this|by|before|after|end of)\s+(week|month|quarter|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)|(\b(today|tomorrow|tonight)\b)|(\bin\s+\d+\s+(day|week|month|hour)s?\b)|(\b\d+\s+(day|week|month|hour)s?\b)/iu;

/** Deliverable vocabulary: things that can exist or be missing. */
const DELIVERABLE = /(\bsend|share|deliver|submit|review|finish|complete|write|draft|publish|deploy|schedule|book|pay|file|sign|reply|respond|email|call|meet|present|ship|upload|attach)\b/iu;

export function assessVagueness(text: string, hasStructuredDue = false): VaguenessVerdict {
  const trimmed = text.trim();
  const reasons: string[] = [];
  const lower = trimmed.toLowerCase();

  const hedged = HEDGES.find((hedge) => lower.includes(hedge));
  if (hedged !== undefined) {
    reasons.push(`hedged wording ("${hedged}")`);
  }
  // A structured due time (the form field, the opportunity's date) is a real
  // anchor; the prose then only needs a deliverable.
  if (!hasStructuredDue && !TEMPORAL.test(trimmed)) {
    reasons.push("no date or time anchor");
  }
  if (!DELIVERABLE.test(trimmed)) {
    reasons.push("no concrete deliverable or action");
  }
  if (trimmed.length < 12) {
    reasons.push("too short to be a promise");
  }

  // One soft signal (hedge or missing anchor) is survivable when there is a
  // clear deliverable; two or more signals require confirmation.
  if (reasons.length >= 2) {
    return { concrete: false, reasons };
  }
  if (hedged !== undefined) {
    reasons.push("hedge present; confirm the wording");
    return { concrete: false, reasons };
  }
  return { concrete: reasons.length === 0, reasons };
}
