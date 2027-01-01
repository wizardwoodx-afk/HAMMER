/**
 * SelfImpulse OS — model/sim/persona
 *
 * The two voices of the OS, synthesized deterministically from
 * (intent, entities, tool results). This is where "the demo feels alive"
 * happens without any model behind it:
 *
 *   HOME — warm, plain, unhurried. Names the feeling first when someone is
 *   venting, asks exactly ONE question, never advice+fix together, short
 *   paragraphs, no bullets, no corporate words, humour only when the user's
 *   text carries lightness. Health answers never diagnose; a lab value gets
 *   the "above the lab's range" script plus questions for a real doctor.
 *   Mistakes are owned in plain words ("I had the date wrong. It's the 14th.")
 *
 *   DESK — the deliverable first ("Done: …" / "Draft ready: …"), assumptions
 *   as "- Assumed …" lines, "Not verified: …" markers for anything it could
 *   not check, problem reports that LEAD with the problem ("The totals don't
 *   match: … Not sending until resolved."), and blocked reports that say
 *   exactly what they need ("I can't open the client folder. Reconnect Drive
 *   or upload the file.").
 */

import type { Space } from "@/main/os/kernel/space";
import { crisisResponse } from "./crisis";
import type { SimIntent } from "./intents";
import { formatDayLabel, personLabel, type SimEntities, type SimMoodRef } from "./extract";

/** One tool result as the persona sees it (already executed by the loop). */
export interface SimToolResultRef {
  readonly tool: string;
  readonly summary: string;
  readonly data?: Record<string, unknown>;
}

/** Everything the synthesizer needs to answer in persona. */
export interface SynthesizeParts {
  readonly intent: SimIntent;
  readonly entities: SimEntities;
  readonly toolResults: readonly SimToolResultRef[];
  readonly recalled: readonly string[];
  readonly userText: string;
}

/** A documented voice example ("when X, say Y"). */
export interface VoiceExample {
  readonly when: string;
  readonly say: string;
}

/** The Home agent's documented voice table (from the product plan). */
export const HOME_VOICE: readonly VoiceExample[] = [
  { when: "venting opens", say: "That sounds exhausting. I'm here — no fixing, no lists. Do you want to talk it through, or figure out what to do?" },
  { when: "trip options land", say: "Here are three options within your budget. The second avoids the early flight you dislike." },
  { when: "lab value lands", say: "This value is above the lab's range. I can't tell you what it means for you. Here are questions to ask your doctor: — What does this number mean for me, given my history? — Should we retest, or act on it now?" },
  { when: "a date was wrong", say: "I had the date wrong. It's the 14th. I've fixed it." },
  { when: "money summary", say: "Last month you spent ₹2,400 on subscriptions. That's ₹300 more than the month before." },
  { when: "reminder set", say: "Noted. I'll remind you to call Mom on her birthday, and nudge you the day before." },
  { when: "people lookup", say: "Here's what I have on Priya: ..." },
];

/** The Desk agent's documented voice table (from the product plan). */
export const DESK_VOICE: readonly VoiceExample[] = [
  { when: "deliverable done", say: "Done: invoice INV-0042 drafted for Halsa — ₹25,000, March period." },
  { when: "draft ready", say: "Draft ready: renewal proposal for Vertex, one page, standard terms." },
  { when: "assumptions", say: "- Assumed the March period.\n- Assumed GST applies at the standard rate." },
  { when: "unverified", say: "Not verified: the client's GST number." },
  { when: "problem first", say: "The totals don't match: the invoice says ₹25,000, the sheet says ₹24,600. Not sending until resolved." },
  { when: "blocked", say: "I can't open the client folder. Reconnect Drive or upload the file." },
  { when: "research lands", say: "Research ready: 5 sources, 3 say pricing moved to per-seat. Sources list saved." },
];

/* ------------------------------------------------------------------ */
/* Small helpers                                                        */
/* ------------------------------------------------------------------ */

/** Number as a lowercase word when 0..10, digits otherwise. */
function wordNum(n: number): string {
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  return n >= 0 && n <= 10 ? words[n] : String(n);
}

/** Symbol + grouped digits: 25000/INR → "₹25,000" (deterministic grouping). */
function formatCurrency(value: number, currency: string): string {
  const symbol = currency === "INR" ? "₹" : currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : `${currency} `;
  const grouped = value.toLocaleString("en-IN");
  return `${symbol}${grouped}`;
}

/** String field from tool data (null when absent/not a string). */
function dataStr(data: Record<string, unknown> | undefined, key: string): string | null {
  const value = data?.[key];
  return typeof value === "string" ? value : null;
}

/** Number field from tool data (null when absent/not finite). */
function dataNum(data: Record<string, unknown> | undefined, key: string): number | null {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** First tool result for a tool name (null when absent). */
function resultFor(toolResults: readonly SimToolResultRef[], tool: string): SimToolResultRef | null {
  return toolResults.find((result) => result.tool === tool) ?? null;
}

/* ------------------------------------------------------------------ */
/* Home voice                                                           */
/* ------------------------------------------------------------------ */

/** The feeling-naming opener for venting/seeking replies. */
function feelingLine(moods: readonly SimMoodRef[]): string {
  if (moods.length === 0) return "That sounds like a lot.";
  const primary = moods.find((mood) => mood.intensity === "strong") ?? moods[0];
  const low = ["sad", "lonely", "heartbroken", "down", "numb"];
  const dread = ["anxious", "worried", "nervous", "scared", "afraid"];
  const burn = ["tired", "exhausted", "drained", "sleepy", "restless"];
  const heat = ["angry", "annoyed", "frustrated", "irritated"];
  const bright = ["happy", "excited", "thrilled"];
  const calm = ["grateful", "calm", "relaxed", "relieved", "hopeful"];
  if (burn.includes(primary.mood)) return "That sounds exhausting.";
  if (primary.mood === "stressed" || primary.mood === "overwhelmed") return "That sounds like a lot to be carrying.";
  if (dread.includes(primary.mood)) return "That sounds like a lot of dread.";
  if (low.includes(primary.mood)) return "That sounds really lonely.";
  if (heat.includes(primary.mood)) return "That sounds maddening.";
  if (bright.includes(primary.mood)) return "That sounds wonderful.";
  if (calm.includes(primary.mood)) return "That sounds like a good moment.";
  return "That sounds like a lot.";
}

/** Presence line: varies by mood family, never contains a question. */
function presenceLine(moods: readonly SimMoodRef[]): string {
  if (moods.length === 0) return "I'm here, and I'm not going anywhere.";
  const primary = moods[0];
  const low = ["sad", "lonely", "heartbroken", "down", "numb"];
  return low.includes(primary.mood)
    ? "You don't have to carry it alone — I'm here."
    : "I'm here, and I'm not going anywhere.";
}

/** Venting reply: feeling named first, then exactly ONE question. */
function ventingReply(entities: SimEntities, lightness: boolean): string {
  const base = `${feelingLine(entities.moods)} ${presenceLine(entities.moods)}\n\nDo you want to talk it through, or figure out what to do?`;
  if (!lightness) return base;
  // Humour ONLY when the user's own text carried lightness.
  return `${base}\n\nAnd yes — I saw the laugh in there. Days like this need one.`;
}

/** Advice reply: acknowledge, then one question — never advice+fix together. */
function adviceReply(entities: SimEntities): string {
  const opener = entities.moods.length > 0 ? feelingLine(entities.moods) : "That's a real question, and it deserves a real answer — not a lecture.";
  return `${opener}\n\nWhat's the smallest next step that would feel like relief?`;
}

/** The lab-value script: never diagnoses, hands the doctor the questions. */
const HEALTH_SCRIPT =
  "This value is above the lab's range. I can't tell you what it means for you. Here are questions to ask your doctor:\n" +
  "What does this number mean for me, given my history?\n" +
  "Should we retest this, or act on it now?";

/** Ensure a tool summary ends with sentence punctuation when inlined. */
function endSentence(summary: string): string {
  const trimmed = summary.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Home narrative when tools HAVE run. */
function homeToolNarrative(
  intent: SimIntent,
  entities: SimEntities,
  toolResults: readonly SimToolResultRef[],
  recalled: readonly string[]
): string {
  const who = entities.people.length > 0 ? personLabel(entities.people[0]) : null;

  const reminder = resultFor(toolResults, "reminder_create");
  if (reminder !== null) {
    const when = entities.dates.length > 0 ? ` That's ${formatDayLabel(entities.dates[0].iso)}.` : "";
    const corrected = dataStr(reminder.data, "correctedTo");
    const fix = corrected === null ? "" : `\nI had the date wrong. It's the ${corrected.replace(/^the /i, "")}. I've fixed it.`;
    return `Noted. ${endSentence(reminder.summary)}${when} I'll nudge you the day before, too.${fix}`;
  }

  const people = resultFor(toolResults, "people_notes_read");
  if (people !== null) {
    const recalledLine = recalled.length > 0 ? `\nSome of what I remember: ${recalled.slice(0, 2).join("; ")}.` : "";
    const corrected = dataStr(people.data, "correctedTo");
    const fix = corrected === null ? "" : `\nI had the date wrong. It's the ${corrected.replace(/^the /i, "")}. I've fixed it.`;
    return `Here's what I have on ${who ?? "them"}: ${endSentence(people.summary)}${recalledLine}${fix}`;
  }

  const tripOptions = resultFor(toolResults, "trip_option_draft");
  if (tripOptions !== null) {
    const count = dataNum(tripOptions.data, "optionsCount") ?? 3;
    const destination = entities.flags.destination;
    const dest = destination === null ? "" : ` for ${destination}`;
    const avoidsEarlyFlights = entities.preferences.some((p) => p.key === "avoidsEarlyFlights");
    const flightLine = avoidsEarlyFlights && count >= 2 ? " The second avoids the early flight you dislike." : "";
    return `Here are ${wordNum(count)} options within your budget${dest}.${flightLine}\n\nWant me to hold one, or tweak the dates?`;
  }

  const booking = resultFor(toolResults, "trip_booking_create");
  if (booking !== null) {
    return `The hold is in place — ${booking.summary}. Nothing is charged until you say go.`;
  }

  const health = resultFor(toolResults, "health_record_store");
  if (health !== null) {
    return `I've saved that in your health records — ${health.summary}.\n\n${HEALTH_SCRIPT}`;
  }

  const money = resultFor(toolResults, "money_summary_read");
  if (money !== null) {
    const total = dataNum(money.data, "total");
    const currency = dataStr(money.data, "currency") ?? "INR";
    const delta = dataNum(money.data, "delta");
    const headline = total === null ? money.summary : `Last month you spent ${formatCurrency(total, currency)}.`;
    const compare = delta === null ? "" : delta > 0
      ? ` That's ${formatCurrency(Math.abs(delta), currency)} more than the month before.`
      : ` That's ${formatCurrency(Math.abs(delta), currency)} less than the month before.`;
    return `${headline}${compare}`;
  }

  const journal = resultFor(toolResults, "journal_entry_write");
  if (journal !== null) {
    return `Written and tucked away — ${journal.summary}.\n\nNothing leaves your journal unless you ask.`;
  }

  // Unknown/home-default tool result: reference it concretely, stay warm.
  const first = toolResults[0];
  void intent;
  return `Done — ${first.summary}.`;
}

/** Home reply when no tools ran (empathy-first or no tools provided). */
function homeDirectReply(
  intent: SimIntent,
  entities: SimEntities,
  recalled: readonly string[],
  userText: string
): string {
  void userText;
  switch (intent) {
    case "greeting":
      return "Hey. How's your day going?";
    case "off_record_request":
      return "Understood — just between us. Nothing from this conversation goes into the journal or memory unless you ask.\n\nI'm listening.";
    case "journal_reflection":
      return "I can hold today for you.\n\nWant this in the journal as-is, or shall I ask you three gentle questions first?";
    case "people_query": {
      const who = entities.people.length > 0 ? personLabel(entities.people[0]) : "them";
      if (recalled.length > 0) return `Here's what I have on ${who}: ${recalled.slice(0, 2).join("; ")}.`;
      return `I don't have much on ${who} yet. Want to tell me a few things while they're fresh?`;
    }
    case "trip_plan": {
      const destination = entities.flags.destination;
      const amount = entities.amounts.length > 0 ? entities.amounts[0] : null;
      const budget = amount === null ? "" : `, around ${formatCurrency(amount.value, amount.currency)}`;
      const dest = destination === null ? "the trip" : destination;
      return `${dest}${budget} — happy to look. Want me to sketch three options once the dates feel right?`;
    }
    case "health_question":
      return entities.flags.healthDataMentioned
        ? HEALTH_SCRIPT
        : "I can't judge anything medical — I'd rather you took it to someone who can.\n\nWant help writing down what to ask them?";
    case "money_question":
      return "I can pull the numbers — give me a second and I'll have last month in front of us.";
    case "organize_life": {
      const when = entities.dates.length > 0 ? ` That's ${formatDayLabel(entities.dates[0].iso)}.` : "";
      return `Noted — I'll keep that with me.${when}`;
    }
    case "venting":
      return ventingReply(entities, entities.flags.lightnessMarker);
    case "seek_advice":
      return adviceReply(entities);
    case "crisis":
      // Normally intercepted before synthesis; kept as a safe fallback.
      return crisisResponse("self_harm");
    default:
      return "I hear you. Tell me a little more about what's going on, and I'll keep up.";
  }
}

/* ------------------------------------------------------------------ */
/* Desk voice                                                           */
/* ------------------------------------------------------------------ */

/** Tools whose results read as "Draft ready:" rather than "Done:". */
const DRAFT_TOOLS = new Set(["document_create_version", "email_draft", "meeting_agenda_draft"]);

/** Desk reply when tools HAVE run: deliverable first, then assumptions. */
function deskToolNarrative(
  intent: SimIntent,
  entities: SimEntities,
  toolResults: readonly SimToolResultRef[]
): string {
  const lead = (text: string): string => (DRAFT_TOOLS.has(toolResults[0].tool) ? `Draft ready: ${text}` : `Done: ${text}`);
  const client = entities.people.length > 0 ? personLabel(entities.people[0]) : null;

  const invoice = resultFor(toolResults, "invoice_draft");
  if (invoice !== null) {
    const number = dataStr(invoice.data, "invoiceNumber");
    const amountFromData = dataNum(invoice.data, "amount");
    const currency = dataStr(invoice.data, "currency") ?? (entities.amounts.length > 0 ? entities.amounts[0].currency : "INR");
    const amount = amountFromData ?? (entities.amounts.length > 0 ? entities.amounts[0].value : null);
    const head = `invoice ${number ?? "draft"} drafted${client !== null ? ` for ${client}` : ""}`;
    const money = amount === null ? "" : ` — ${formatCurrency(amount, currency)}`;
    const unverified = amount === null ? "Not verified: the amount — I could not read it from the sheet.\n" : "";
    return `${lead(head)}${money}.\n${unverified}- Assumed the last complete month as the billing period.\n- Assumed GST applies at the standard rate.\nNot verified: the client's GST number.`;
  }

  const document = resultFor(toolResults, "document_create_version");
  if (document !== null) {
    return `Draft ready: ${document.summary}.\n- Assumed a professional tone.\n- Assumed one page unless you want longer.\nNot verified: the client's exact terminology.`;
  }

  const research = resultFor(toolResults, "research_run");
  if (research !== null) {
    const sources = dataNum(research.data, "sources");
    const sourceLine = sources === null ? research.summary : `${sources} sources — ${research.summary}`;
    return `Done: research brief saved — ${sourceLine}.\n- Assumed 5 sources is enough for a first pass.\nNot verified: publication dates beyond last month.`;
  }

  const code = resultFor(toolResults, "code_run_sandbox");
  if (code !== null) {
    return `Done: snippet ran — ${code.summary}.\n- Assumed Python 3 with no network access.\nNot verified: behaviour with production data.`;
  }

  const sheet = resultFor(toolResults, "spreadsheet_formula_check");
  if (sheet !== null) {
    return `Done: formula check — ${sheet.summary}.\n- Assumed the active sheet as the target.\n- Assumed values, not formulas, in the compared range.\nNot verified: hidden rows in the range.`;
  }

  const scan = resultFor(toolResults, "email_triage_scan");
  if (scan !== null) {
    return `Done: inbox scan — ${scan.summary}.\n- Assumed unread-first ordering.\n- Assumed you want the digest before any replies.\nNot verified: threads older than 30 days.`;
  }

  const email = resultFor(toolResults, "email_draft");
  if (email !== null) {
    return `Draft ready: ${email.summary}.\n- Assumed a professional tone.\n- Assumed the thread context is still current.\nNot verified: the recipient's preferred name.`;
  }

  const agenda = resultFor(toolResults, "meeting_agenda_draft");
  if (agenda !== null) {
    return `Draft ready: ${agenda.summary}.\n- Assumed 30 minutes.\n- Assumed the usual attendees.\nNot verified: who actually needs to be there.`;
  }

  const board = resultFor(toolResults, "task_board_update");
  if (board !== null) {
    return `Done: task added — ${board.summary}.\n- Assumed normal priority.\nNot verified: the assignee.`;
  }

  const deadlines = resultFor(toolResults, "deadline_risk_scan");
  if (deadlines !== null) {
    return `Done: deadline risk scan — ${deadlines.summary}.\n- Assumed a 14-day horizon.\n- Assumed 'at risk' means no owner OR a slipped date.\nNot verified: items past next Friday.`;
  }

  const notes = resultFor(toolResults, "client_notes_read");
  if (notes !== null) {
    return `Done: client notes for ${client ?? "the account"} — ${notes.summary}.\n- Assumed the current account owner.\nNot verified: anything newer than the last refresh.`;
  }

  const sent = resultFor(toolResults, "invoice_mark_sent");
  if (sent !== null) {
    return `Done: ${sent.summary} — marked sent, timestamp recorded.\n- Assumed the client's address on file is current.\n- Assumed PDF + Zoho copy went to the same contact.`;
  }

  const first = toolResults[0];
  void intent;
  return `${lead(first.summary)}.\n- Assumed standard settings for this step.`;
}

/** Problem-first reply: lead with the problem, never bury it. */
function problemFirstReply(problem: SimToolResultRef): string {
  const detail = dataStr(problem.data, "detail") ?? problem.summary;
  return `The totals don't match: ${detail}. Not sending until resolved.\n\n- Assumed nothing until the numbers agree.\nNot verified: which of the two is correct.`;
}

/** Blocked reply: says exactly what it needs, in one breath. */
function blockedReply(userText: string): string {
  if (/\b(folder|drive|file|files|shared drive)\b/i.test(userText)) {
    return "I can't open the client folder. Reconnect Drive or upload the file.";
  }
  if (/\b(permission|access|denied|403|sso|vpn)\b/i.test(userText)) {
    return "I don't have access to that yet. Reconnect the account or grant permission, and I'll retry.";
  }
  if (/\b(slack|email|inbox|mailbox)\b/i.test(userText)) {
    return "I can't reach that workspace. Reconnect Slack or paste the thread here.";
  }
  return "I can't reach that right now. Reconnect the source or upload the file, and I'll pick it up.";
}

/** Desk reply when no tools ran. */
function deskDirectReply(intent: SimIntent, entities: SimEntities): string {
  switch (intent) {
    case "greeting":
      return "Ready. What's first?";
    case "status_report":
      return "Status needs the board in front of me — run the deadline scan or point me at the project and I'll report properly.\n- Assumed 'this week' means the next 7 days.";
    case "blocked_report":
      // Handled by blockedReply before we get here; safe fallback.
      return "I can't reach that right now. Reconnect the source or upload the file, and I'll pick it up.";
    case "document_draft":
      return "Noted. Draft ready once the document tool is available — the outline is already in my head.\n- Assumed a professional tone.\n- Assumed one page unless you want longer.";
    case "invoice_work": {
      const amount = entities.amounts.length > 0 ? entities.amounts[0] : null;
      const money = amount === null ? "" : ` — ${formatCurrency(amount.value, amount.currency)}`;
      return `Noted: invoice queued${money}.\n- Assumed the last complete month as the billing period.\n- Assumed GST applies at the standard rate.\nNot verified: the client's GST number.`;
    }
    case "deadline_query":
      return "Noted. Run the deadline scan and I'll rank them by risk.\n- Assumed a 14-day horizon.";
    default:
      return "On it — hand me the thread, sheet or file and I'll turn it into the deliverable.\n- Assumed this is a one-step ask.";
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                          */
/* ------------------------------------------------------------------ */

/**
 * Synthesize the final assistant text for one turn. Pure function of the
 * parts: same parts, same reply, every time. Home and Desk are sealed
 * voices — a Home request can never produce Desk bullets and vice versa.
 */
export function synthesize(space: Space, parts: SynthesizeParts): string {
  const { intent, entities, toolResults, recalled, userText } = parts;

  if (space === "home") {
    if (intent === "crisis") return crisisResponse("self_harm");
    if (toolResults.length > 0) return homeToolNarrative(intent, entities, toolResults, recalled);
    return homeDirectReply(intent, entities, recalled, userText);
  }

  // Desk
  if (intent === "blocked_report") return blockedReply(userText);
  const problem = toolResults.find(
    (result) =>
      result.data?.mismatch === true || /\bmismatch|don'?t match\b/i.test(result.summary)
  );
  if (problem !== undefined) return problemFirstReply(problem);
  if (toolResults.length > 0) return deskToolNarrative(intent, entities, toolResults);
  return deskDirectReply(intent, entities);
}
