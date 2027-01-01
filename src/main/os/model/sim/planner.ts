/**
 * SelfImpulse OS — model/sim/planner
 *
 * The deterministic tool planner. `planTools` maps (intent, entities) to the
 * concrete tool calls the loop should execute — empathy-first intents
 * (venting, seek_advice, crisis, greeting, blocked_report) plan ZERO tools
 * on purpose: the persona answers those directly.
 *
 * Hard rules baked in:
 *   - only tools that are PRESENT in the caller's tool list, by exact name;
 *     the planner can never invent or rename a tool;
 *   - irreversible side effects need explicit wording: `trip_booking_create`
 *     appears only on book/confirm/reserve wording, `invoice_mark_sent` only
 *     on an explicit "send/mark sent" phrase;
 *   - ids are `sim_${osId("call")}` from the kernel id factory — never
 *     Math.random, never reused.
 */

import type { Space } from "@/main/os/kernel/space";
import { osId } from "@/main/os/kernel/ids";
import type { ModelToolCall, ModelToolSpec } from "@/main/os/model/types";
import type { SimIntent } from "./intents";
import { personLabel, type SimEntities } from "./extract";

/**
 * Intent → ordered preferred tool names (may be absent from the tool list,
 * in which case that leg is skipped). Unmapped intents (greeting, venting,
 * seek_advice, crisis, off_record_request, status_report, blocked_report,
 * general) plan no tools — empathy or the direct answer comes first.
 */
const TOOL_MAP: Partial<Record<SimIntent, readonly string[]>> = {
  // Home
  organize_life: ["reminder_create"],
  trip_plan: ["trip_option_draft", "trip_booking_create"],
  health_question: ["health_record_store"],
  money_question: ["money_summary_read"],
  journal_reflection: ["journal_entry_write"],
  people_query: ["people_notes_read"],
  // Desk
  task_delegate: ["task_board_update"],
  document_draft: ["document_create_version"],
  spreadsheet_work: ["spreadsheet_formula_check"],
  research_request: ["research_run"],
  code_request: ["code_run_sandbox"],
  email_triage: ["email_draft", "email_triage_scan"],
  meeting_prep: ["meeting_agenda_draft"],
  invoice_work: ["invoice_draft", "invoice_mark_sent"],
  deadline_query: ["deadline_risk_scan"],
  client_query: ["client_notes_read"],
};

/** Tool names gated behind explicit user wording (irreversible effects). */
const WORDING_GATES: Readonly<Record<string, keyof SimEntities["flags"]>> = {
  trip_booking_create: "bookingWording",
  invoice_mark_sent: "sendInvoiceWording",
  journal_entry_write: "journalWording",
  health_record_store: "healthDataMentioned",
};

/** Intent-specific gates that swap the primary tool (not just add one). */
const SWAP_GATES: Partial<Record<SimIntent, { flag: keyof SimEntities["flags"]; on: string; off: string }>> = {
  email_triage: { flag: "replyWording", on: "email_draft", off: "email_triage_scan" },
};

/** First person label in the entities (or null). */
function firstPerson(entities: SimEntities): string | null {
  return entities.people.length > 0 ? personLabel(entities.people[0]) : null;
}

/** Title for reminder/task-style calls, from explicit title or entities. */
function deriveTitle(entities: SimEntities): string {
  if (entities.flags.taskTitle !== null) return entities.flags.taskTitle;
  const person = firstPerson(entities);
  if (person !== null) return `Call ${person}`;
  if (entities.subjects.length > 0) {
    const subject = entities.subjects[0];
    return subject.charAt(0).toUpperCase() + subject.slice(1);
  }
  return "Follow up";
}

/** Build args for one tool from extracted entities + sane defaults. */
function buildArgs(tool: string, intent: SimIntent, entities: SimEntities): Record<string, unknown> {
  const firstDate = entities.dates.length > 0 ? entities.dates[0].iso : null;
  const secondDate = entities.dates.length > 1 ? entities.dates[1].iso : null;
  const amount = entities.amounts.length > 0 ? entities.amounts[0] : null;
  const person = firstPerson(entities);

  switch (tool) {
    case "reminder_create":
      return {
        title: deriveTitle(entities),
        note: "",
        ...(firstDate !== null ? { due: firstDate } : {}),
      };
    case "trip_option_draft":
      return {
        destination: entities.flags.destination,
        windowStart: firstDate,
        windowEnd: secondDate,
        budgetTotal: amount === null ? null : amount.value,
        budgetCurrency: amount === null ? "INR" : amount.currency,
        preferences: entities.preferences.map((preference) => preference.raw),
      };
    case "trip_booking_create":
      return {
        optionNumber: 1,
        windowStart: firstDate,
        destination: entities.flags.destination,
        confirmed: false,
        note: "Hold only — nothing charged until the user approves.",
      };
    case "health_record_store":
      return {
        kind: "lab_report",
        testName: entities.subjects.length > 0 ? entities.subjects[0] : "blood work",
        values: [],
        recordedAt: firstDate,
      };
    case "money_summary_read":
      return {
        period: "last_month",
        categories: entities.subjects.slice(0, 3),
      };
    case "journal_entry_write":
      return {
        mode: "freeform",
        topics: entities.subjects.slice(0, 3),
        at: firstDate,
      };
    case "people_notes_read":
      return {
        who: person ?? "unknown",
        name: entities.people.length > 0 ? entities.people[0].name : null,
        relation: entities.people.length > 0 ? entities.people[0].relation : null,
      };
    case "task_board_update":
      return {
        action: "add",
        title: deriveTitle(entities),
        due: firstDate,
        priority: "normal",
      };
    case "document_create_version":
      return {
        title: entities.subjects.length > 0
          ? `${entities.subjects[0]} draft`
          : "draft",
        changeSummary: `initial draft (${intent})`,
        body: "",
      };
    case "spreadsheet_formula_check":
      return {
        sheet: entities.subjects.length > 0 ? entities.subjects[0] : "active sheet",
        formula: null,
        range: null,
      };
    case "research_run":
      return {
        topic: entities.subjects.length > 0 ? entities.subjects.join(" ") : "research topic",
        maxSources: 5,
        depth: "standard",
      };
    case "code_run_sandbox":
      return {
        language: "python",
        snippet: "",
        timeoutMs: 5_000,
      };
    case "email_draft":
      return {
        to: person ?? "recipient",
        tone: "professional",
        about: entities.subjects.slice(0, 3),
      };
    case "email_triage_scan":
      return {
        folder: "inbox",
        unreadOnly: true,
        limit: 25,
      };
    case "meeting_agenda_draft":
      return {
        meeting: entities.subjects.length > 0 ? entities.subjects[0] : "sync",
        durationMinutes: 30,
        attendees: entities.people.map((p) => personLabel(p)),
      };
    case "invoice_draft":
      return {
        client: person ?? "client",
        amount: amount === null ? null : amount.value,
        currency: amount === null ? "INR" : amount.currency,
        period: "last_month",
      };
    case "invoice_mark_sent":
      return {
        invoiceNumber: null,
        sentAt: firstDate,
      };
    case "deadline_risk_scan":
      return {
        horizonDays: 14,
        includeDone: false,
      };
    case "client_notes_read":
      return {
        client: person ?? (entities.subjects.length > 0 ? entities.subjects[0] : null),
      };
    default:
      // Unknown tool names never reach here (filtered by presence), but a
      // defensive empty-args keeps the call shape valid regardless.
      return {};
  }
}

/**
 * Plan the tool calls for one turn. Intent + entities decide WHAT to call;
 * the provided tool list decides what is ALLOWED to exist. Every call id is
 * a fresh `sim_${osId("call")}`. Pure except id generation; deterministic
 * for the same (intent, entities, tools, space).
 */
export function planTools(
  intent: SimIntent,
  entities: SimEntities,
  tools: readonly ModelToolSpec[],
  space: Space
): ModelToolCall[] {
  void space; // kept in the signature for space-aware planning later
  const present = new Set(tools.map((tool) => tool.name));

  // Intent-level tool swap (email reply vs email scan).
  const swap = SWAP_GATES[intent];
  let candidates: readonly string[] = TOOL_MAP[intent] ?? [];
  if (swap !== undefined) {
    const wantsOn = Boolean(entities.flags[swap.flag]);
    candidates = candidates.filter((name) => name !== swap.on && name !== swap.off);
    candidates = [wantsOn ? swap.on : swap.off, ...candidates];
  }

  const calls: ModelToolCall[] = [];
  for (const name of candidates) {
    if (!present.has(name)) continue; // unknown tools DO NOT EXIST
    const gate = WORDING_GATES[name];
    if (gate !== undefined && !entities.flags[gate]) continue;
    calls.push({
      id: `sim_${osId("call")}`,
      name,
      args: buildArgs(name, intent, entities),
    });
  }
  return calls;
}
