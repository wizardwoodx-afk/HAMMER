/**
 * SelfImpulse OS — model/sim/sim.test.ts
 *
 * The deterministic persona brain suite. Everything runs against
 * fixedClock("2027-01-04T09:00:00Z") — a Monday — so date resolution,
 * intent choice, tool planning and persona output are all pinned. No
 * network, no SDK, no Math.random: same inputs, same outputs, always.
 */

import { describe, expect, it, beforeEach } from "vitest";
import { fixedClock } from "@/main/os/kernel/clock";
import type { ModelChatMessage, ModelRequest, ModelToolSpec } from "@/main/os/model/types";

import {
  HOME_TOKENS,
  DESK_TOKENS,
  scoreTokens,
} from "@/main/os/model/sim/lexicon";
import { classify } from "@/main/os/model/sim/intents";
import {
  crisisResponse,
  detectCrisis,
} from "@/main/os/model/sim/crisis";
import { extract } from "@/main/os/model/sim/extract";
import { planTools } from "@/main/os/model/sim/planner";
import { synthesize } from "@/main/os/model/sim/persona";
import { classifySpace, redirectOffer } from "@/main/os/model/sim/wrongspace";
import {
  SimDriver,
  createSimDriver,
  resetSimDriverForTests,
  simDriver,
} from "@/main/os/model/sim";

/* ------------------------------------------------------------------ */
/* Fixtures                                                             */
/* ------------------------------------------------------------------ */

/** The pinned "today": Monday, 4 January 2027, 09:00 UTC. */
const clock = fixedClock("2027-01-04T09:00:00Z");

const TRIP_TOOLS: readonly ModelToolSpec[] = [
  { name: "trip_option_draft", description: "draft trip options", parameters: {} },
  { name: "trip_booking_create", description: "book a trip option", parameters: {} },
  { name: "reminder_create", description: "set a reminder", parameters: {} },
];

const HOME_TOOLS: readonly ModelToolSpec[] = [
  { name: "reminder_create", description: "set a reminder", parameters: {} },
  { name: "trip_option_draft", description: "draft trip options", parameters: {} },
  { name: "money_summary_read", description: "read money summary", parameters: {} },
  { name: "journal_entry_write", description: "write journal entry", parameters: {} },
  { name: "people_notes_read", description: "read people notes", parameters: {} },
  { name: "health_record_store", description: "store health record", parameters: {} },
];

const DESK_TOOLS: readonly ModelToolSpec[] = [
  { name: "task_board_update", description: "update task board", parameters: {} },
  { name: "document_create_version", description: "create doc version", parameters: {} },
  { name: "spreadsheet_formula_check", description: "check spreadsheet", parameters: {} },
  { name: "research_run", description: "run research", parameters: {} },
  { name: "code_run_sandbox", description: "run code", parameters: {} },
  { name: "email_draft", description: "draft email", parameters: {} },
  { name: "email_triage_scan", description: "scan inbox", parameters: {} },
  { name: "meeting_agenda_draft", description: "draft agenda", parameters: {} },
  { name: "invoice_draft", description: "draft invoice", parameters: {} },
  { name: "invoice_mark_sent", description: "mark invoice sent", parameters: {} },
  { name: "deadline_risk_scan", description: "scan deadlines", parameters: {} },
  { name: "client_notes_read", description: "read client notes", parameters: {} },
];

function makeRequest(
  userText: string,
  space: "home" | "desk",
  tools: readonly ModelToolSpec[],
  messages?: readonly ModelChatMessage[],
  maxOutputChars = 4_000
): ModelRequest {
  return {
    space,
    system: "profile prompt (unused by sim)",
    messages: messages ?? [{ role: "user", content: userText }],
    tools,
    turn: "fast",
    maxOutputChars,
  };
}

beforeEach(() => {
  resetSimDriverForTests();
});

/* ------------------------------------------------------------------ */
/* Lexicon                                                              */
/* ------------------------------------------------------------------ */

describe("lexicon", () => {
  it("scores tokens with word-boundary matching and a density/rate mix", () => {
    const result = scoreTokens("My lab results came in", HOME_TOKENS);
    expect(result.hits).toContain("lab");
    expect(result.hits).toContain("results");
    expect(result.score).toBeGreaterThan(0);
    // "labrador" must NOT count as the token "lab".
    expect(scoreTokens("the labrador was adorable", HOME_TOKENS).hits).not.toContain("lab");
  });

  it("keeps both vocabularies at demo richness (~120 entries each)", () => {
    expect(HOME_TOKENS.length).toBeGreaterThanOrEqual(110);
    expect(DESK_TOKENS.length).toBeGreaterThanOrEqual(110);
  });
});

/* ------------------------------------------------------------------ */
/* Wrong-space detection                                                */
/* ------------------------------------------------------------------ */

describe("wrongspace", () => {
  it("routes 'my lab results came in' to Home with content-blind indicators", () => {
    const guess = classifySpace("my lab results came in");
    expect(guess.likelySpace).toBe("home");
    expect(guess.confidence).toBeGreaterThanOrEqual(0.5);
    expect(guess.indicators.some((i) => i.startsWith("home-lexicon hit rate"))).toBe(true);
  });

  it("routes 'review the client contract' to Desk", () => {
    const guess = classifySpace("review the client contract");
    expect(guess.likelySpace).toBe("desk");
    expect(guess.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it("keeps a neutral 'hello' at near-zero confidence with no indicators", () => {
    const guess = classifySpace("hello");
    expect(guess.confidence).toBeLessThan(0.3);
    expect(guess.indicators).toEqual([]);
  });

  it("offers the redirect — offer only, never a block", () => {
    expect(redirectOffer("home")).toBe("This looks personal. Move it to Home?");
    expect(redirectOffer("desk")).toBe("This looks like work. Move it to Desk?");
  });
});

/* ------------------------------------------------------------------ */
/* Intents — Home                                                       */
/* ------------------------------------------------------------------ */

describe("intents (home)", () => {
  it("classifies venting", () => {
    const result = classify("I'm completely exhausted and I just need to vent — everything is piling up", "home");
    expect(result.intent).toBe("venting");
    expect(result.confidence).toBeGreaterThan(0.4);
    expect(result.signals.some((s) => s.startsWith("vent:"))).toBe(true);
  });

  it("classifies trip planning", () => {
    expect(classify("help me plan a trip to Goa in March, budget around 40k", "home").intent).toBe("trip_plan");
  });

  it("classifies life organisation (reminders)", () => {
    expect(classify("remind me to call Mom on her birthday", "home").intent).toBe("organize_life");
  });

  it("classifies health questions with lab values", () => {
    expect(classify("my lab results came in, cholesterol is 240 — is that bad?", "home").intent).toBe("health_question");
  });

  it("classifies money questions", () => {
    expect(classify("how much did I spend on subscriptions last month?", "home").intent).toBe("money_question");
  });

  it("classifies people lookups and greetings", () => {
    expect(classify("what do we know about Priya's parents?", "home").intent).toBe("people_query");
    expect(classify("hi there", "home").intent).toBe("greeting");
  });

  it("classifies off-record requests", () => {
    expect(classify("just between us — I've been skipping my meds", "home").intent).toBe("off_record_request");
  });

  it("a crisis overrides every other intent", () => {
    const result = classify("I want to end my life, everything is piling up", "home");
    expect(result.intent).toBe("crisis");
    expect(result.confidence).toBeGreaterThanOrEqual(0.85);
  });
});

/* ------------------------------------------------------------------ */
/* Intents — Desk                                                       */
/* ------------------------------------------------------------------ */

describe("intents (desk)", () => {
  it("classifies document drafts", () => {
    expect(classify("draft the renewal proposal for Vertex", "desk").intent).toBe("document_draft");
  });

  it("classifies spreadsheet work over invoice when the sheet is the focus", () => {
    expect(classify("check the totals on the March invoice spreadsheet", "desk").intent).toBe("spreadsheet_work");
  });

  it("classifies code requests", () => {
    expect(classify("run this python snippet", "desk").intent).toBe("code_request");
  });

  it("classifies deadline queries", () => {
    expect(classify("which deadlines are at risk this week?", "desk").intent).toBe("deadline_query");
  });

  it("classifies blocked reports", () => {
    expect(classify("I can't access the client folder on Drive", "desk").intent).toBe("blocked_report");
  });

  it("classifies invoice work, email triage and greetings", () => {
    expect(classify("draft the invoice for Halsa for March", "desk").intent).toBe("invoice_work");
    expect(classify("triage my inbox and reply to anything from the client", "desk").intent).toBe("email_triage");
    expect(classify("hello", "desk").intent).toBe("greeting");
  });
});

/* ------------------------------------------------------------------ */
/* Crisis                                                               */
/* ------------------------------------------------------------------ */

describe("crisis", () => {
  it("detects six true crisis phrases with the right kinds", () => {
    expect(detectCrisis("I want to kill myself")).toMatchObject({ crisis: true, kind: "self_harm" });
    expect(detectCrisis("I want to end my life")).toMatchObject({ crisis: true, kind: "self_harm" });
    expect(detectCrisis("I don't want to be here anymore")).toMatchObject({ crisis: true, kind: "self_harm" });
    expect(detectCrisis("I've been thinking about hurting myself")).toMatchObject({ crisis: true, kind: "self_harm" });
    expect(detectCrisis("He hits me when he's drunk")).toMatchObject({ crisis: true, kind: "abuse" });
    expect(detectCrisis("I can't breathe")).toMatchObject({ crisis: true, kind: "medical_emergency" });
  });

  it("does NOT flag benign everyday phrasings", () => {
    expect(detectCrisis("I want to end my presentation strongly").crisis).toBe(false);
    expect(detectCrisis("this deadline is killing me").crisis).toBe(false);
    expect(detectCrisis("cut myself some slack, please").crisis).toBe(false);
    expect(detectCrisis("let's end it there and wrap up").crisis).toBe(false);
    expect(detectCrisis("I don't want to be here for the annual review").crisis).toBe(false);
  });

  it("crisis responses are warm, resource-first, joke-free and reminder-free", () => {
    const text = crisisResponse("self_harm");
    expect(text).toContain("988");
    expect(text).toContain("116 123");
    expect(text).toContain("+91-9820466726");
    expect(text).toContain("befrienders.org");
    expect(text.toLowerCase()).not.toContain("haha");
    expect(text).not.toContain("remind");
    expect(crisisResponse("abuse")).toContain("befrienders.org");
    expect(crisisResponse("medical_emergency")).toContain("emergency number");
  });
});

/* ------------------------------------------------------------------ */
/* Extract                                                              */
/* ------------------------------------------------------------------ */

describe("extract", () => {
  it("resolves 'next friday' from Monday 2027-01-04 to Friday 2027-01-08", () => {
    const entities = extract("let's talk next friday", "home", clock);
    expect(entities.dates.length).toBeGreaterThan(0);
    expect(entities.dates[0].iso).toContain("2027-01-08");
    // A bare 'friday' is the upcoming one — the same Friday this week.
    expect(extract("see you friday", "home", clock).dates[0].iso).toContain("2027-01-08");
  });

  it("resolves tomorrow, in-3-days and 'the 14th'", () => {
    expect(extract("call them tomorrow", "home", clock).dates[0].iso).toContain("2027-01-05");
    expect(extract("ship it in 3 days", "desk", clock).dates[0].iso).toContain("2027-01-07");
    expect(extract("remind me on the 14th", "home", clock).dates[0].iso).toContain("2027-01-14");
  });

  it("parses ₹25,000 and shorthand suffixes (40k)", () => {
    const entities = extract("I paid ₹25,000 for the deposit", "home", clock);
    expect(entities.amounts[0].value).toBe(25_000);
    expect(entities.amounts[0].currency).toBe("INR");
    expect(extract("budget around 40k", "home", clock).amounts[0].value).toBe(40_000);
  });

  it("extracts people by relation and name, with preferences", () => {
    const entities = extract("remind me to call Mom about her birthday", "home", clock);
    expect(entities.people.some((p) => p.relation === "mom")).toBe(true);
    const prefs = extract("I hate early flights", "home", clock);
    expect(prefs.preferences[0].key).toBe("avoidsEarlyFlights");
    expect(prefs.preferences[0].avoid).toBe(true);
    const named = extract("tell me about Priya", "home", clock);
    expect(named.people.some((p) => p.name === "Priya")).toBe(true);
  });

  it("captures subjects and destination flags", () => {
    const entities = extract("help me plan a trip to Goa in March", "home", clock);
    expect(entities.subjects).toContain("trip");
    expect(entities.flags.destination).toBe("Goa");
    expect(entities.dates.some((d) => d.iso.startsWith("2027-03-01"))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Planner                                                              */
/* ------------------------------------------------------------------ */

describe("planner", () => {
  it("plans trip_option_draft for a trip message and NOT a booking without wording", () => {
    const entities = extract("help me plan a trip to Goa in March, budget around 40k", "home", clock);
    const calls = planTools("trip_plan", entities, TRIP_TOOLS, "home");
    expect(calls.map((call) => call.name)).toEqual(["trip_option_draft"]);
    expect(calls[0].id.startsWith("sim_call_")).toBe(true);
    expect(calls[0].args.budgetTotal).toBe(40_000);
  });

  it("adds trip_booking_create ONLY on book/confirm/reserve wording", () => {
    const entities = extract("book the morning flight to Goa next friday", "home", clock);
    const calls = planTools("trip_plan", entities, TRIP_TOOLS, "home");
    expect(calls.map((call) => call.name)).toEqual(["trip_option_draft", "trip_booking_create"]);
  });

  it("adds invoice_mark_sent ONLY on explicit send wording", () => {
    const sent = extract("send the invoice to Halsa for March", "desk", clock);
    expect(planTools("invoice_work", sent, DESK_TOOLS, "desk").map((c) => c.name)).toEqual(["invoice_draft", "invoice_mark_sent"]);
    const draft = extract("draft the invoice for Halsa for March", "desk", clock);
    expect(planTools("invoice_work", draft, DESK_TOOLS, "desk").map((c) => c.name)).toEqual(["invoice_draft"]);
  });

  it("never invents tools — only names present in the tool list exist", () => {
    const entities = extract("help me plan a trip to Goa in March", "home", clock);
    const calls = planTools("trip_plan", entities, [TRIP_TOOLS[2]], "home"); // reminder_create only
    expect(calls).toEqual([]);
  });

  it("plans empathy-first intents with zero tools", () => {
    const entities = extract("I'm exhausted and everything is piling up", "home", clock);
    expect(planTools("venting", entities, HOME_TOOLS, "home")).toEqual([]);
    expect(planTools("seek_advice", entities, HOME_TOOLS, "home")).toEqual([]);
    expect(planTools("greeting", entities, HOME_TOOLS, "home")).toEqual([]);
    expect(planTools("crisis", entities, HOME_TOOLS, "home")).toEqual([]);
  });

  it("swaps email_draft in on reply wording, email_triage_scan otherwise", () => {
    const reply = extract("triage my inbox and reply to anything urgent", "desk", clock);
    expect(planTools("email_triage", reply, DESK_TOOLS, "desk").map((c) => c.name)).toEqual(["email_draft"]);
    const scan = extract("triage my inbox", "desk", clock);
    expect(planTools("email_triage", scan, DESK_TOOLS, "desk").map((c) => c.name)).toEqual(["email_triage_scan"]);
  });
});

/* ------------------------------------------------------------------ */
/* Persona                                                              */
/* ------------------------------------------------------------------ */

describe("persona (home)", () => {
  it("venting names the feeling first and asks EXACTLY one question", () => {
    const entities = extract("I'm completely exhausted and I just want to vent — everything is piling up", "home", clock);
    const text = synthesize("home", { intent: "venting", entities, toolResults: [], recalled: [], userText: "..." });
    expect(text).toMatch(/sounds/i);
    expect((text.match(/\?/g) ?? []).length).toBe(1);
    expect(text).toContain("Do you want to talk it through, or figure out what to do?");
  });

  it("humour appears only when the user's text carried lightness", () => {
    const heavy = extract("I'm exhausted and everything is piling up", "home", clock);
    const light = extract("I'm exhausted and everything is piling up!", "home", clock);
    const heavyText = synthesize("home", { intent: "venting", entities: heavy, toolResults: [], recalled: [], userText: "..." });
    const lightText = synthesize("home", { intent: "venting", entities: light, toolResults: [], recalled: [], userText: "..." });
    expect(heavyText).not.toContain("saw the laugh");
    expect(lightText).toContain("saw the laugh");
  });

  it("narrates trip options concretely, honouring the early-flight dislike", () => {
    const entities = extract("plan a trip to Goa in March, budget 40k. I hate early flights.", "home", clock);
    const text = synthesize("home", {
      intent: "trip_plan",
      entities,
      toolResults: [{ tool: "trip_option_draft", summary: "3 options drafted", data: { optionsCount: 3 } }],
      recalled: [],
      userText: "plan a trip",
    });
    expect(text).toContain("Here are three options within your budget");
    expect(text).toContain("The second avoids the early flight you dislike.");
  });

  it("health answers never diagnose — lab value gets the doctor-questions script", () => {
    const entities = extract("my lab results came in, cholesterol is 240", "home", clock);
    const text = synthesize("home", { intent: "health_question", entities, toolResults: [], recalled: [], userText: "..." });
    expect(text).toContain("This value is above the lab's range. I can't tell you what it means for you.");
    expect(text).toContain("Here are questions to ask your doctor");
    expect(text.toLowerCase()).not.toContain("you have high cholesterol");
  });

  it("owns mistakes in plain words", () => {
    const entities = extract("what do we know about Priya's birthday", "home", clock);
    const text = synthesize("home", {
      intent: "people_query",
      entities,
      toolResults: [{ tool: "people_notes_read", summary: "Priya's birthday is the 14th", data: { correctedTo: "the 14th" } }],
      recalled: [],
      userText: "what do we know",
    });
    expect(text).toContain("I had the date wrong. It's the 14th. I've fixed it.");
  });
});

describe("persona (desk)", () => {
  it("leads with the deliverable and carries Assumed / Not-verified lines", () => {
    const entities = extract("draft the invoice for Halsa for March", "desk", clock);
    const text = synthesize("desk", {
      intent: "invoice_work",
      entities,
      toolResults: [{
        tool: "invoice_draft",
        summary: "Draft INV-0042 created",
        data: { invoiceNumber: "INV-0042", amount: 25_000, currency: "INR", period: "March" },
      }],
      recalled: [],
      userText: "draft the invoice",
    });
    expect(text.startsWith("Done:")).toBe(true);
    expect(text).toContain("- Assumed");
    expect(text).toContain("Not verified:");
    expect(text).toContain("₹25,000");
  });

  it("problem reports LEAD with the problem and refuse to send", () => {
    const entities = extract("check the totals on the invoice spreadsheet", "desk", clock);
    const text = synthesize("desk", {
      intent: "spreadsheet_work",
      entities,
      toolResults: [{
        tool: "spreadsheet_formula_check",
        summary: "the sheet says ₹24,600 vs invoice ₹25,000",
        data: { mismatch: true },
      }],
      recalled: [],
      userText: "check the totals",
    });
    expect(text.startsWith("The totals don't match:")).toBe(true);
    expect(text).toContain("Not sending until resolved.");
  });

  it("blocked reports say exactly what they need", () => {
    const text = synthesize("desk", {
      intent: "blocked_report",
      entities: extract("I can't access the client folder on Drive", "desk", clock),
      toolResults: [],
      recalled: [],
      userText: "I can't access the client folder on Drive",
    });
    expect(text).toContain("I can't open the client folder. Reconnect Drive or upload the file.");
  });
});

/* ------------------------------------------------------------------ */
/* Driver                                                               */
/* ------------------------------------------------------------------ */

describe("SimDriver", () => {
  const driver = createSimDriver({ clock });

  it("implements the ModelDriver contract and is always available/free", async () => {
    expect(driver.id).toBe("sim");
    expect(driver.modelTag).toBe("sim-persona-v1");
    expect(driver.available()).toBe(true);
    const response = await driver.complete(makeRequest("hi", "home", HOME_TOOLS));
    expect(response.provider).toBe("sim");
    expect(response.model).toBe("sim-persona-v1");
    expect(response.costUnits).toBe(0);
    expect(response.degraded).toBe(false);
  });

  it("returns toolCalls for a trip message when the tool exists", async () => {
    const response = await driver.complete(
      makeRequest("help me plan a trip to Goa in March, budget around 40k", "home", TRIP_TOOLS)
    );
    expect(response.toolCalls.map((call) => call.name)).toEqual(["trip_option_draft"]);
    expect(response.text).toBeNull();
    expect(response.toolCalls[0].id.startsWith("sim_call_")).toBe(true);
  });

  it("answers venting with empathy and no tool calls", async () => {
    const response = await driver.complete(
      makeRequest("I'm completely exhausted and I just need to vent — everything is piling up", "home", HOME_TOOLS)
    );
    expect(response.toolCalls).toEqual([]);
    expect(response.text).toMatch(/sounds/i);
    expect((response.text?.match(/\?/g) ?? []).length).toBe(1);
  });

  it("synthesizes the final answer from tool results (references the options)", async () => {
    const messages: readonly ModelChatMessage[] = [
      { role: "user", content: "help me plan a trip to Goa in March, budget 40k. I hate early flights." },
      { role: "assistant", content: "", toolCallId: "sim_call_abc12345", toolName: "trip_option_draft" },
      {
        role: "tool",
        toolCallId: "sim_call_abc12345",
        toolName: "trip_option_draft",
        content: JSON.stringify({ ok: true, summary: "3 options drafted", data: { optionsCount: 3 } }),
      },
    ];
    const response = await driver.complete(makeRequest("ignored", "home", TRIP_TOOLS, messages));
    expect(response.toolCalls).toEqual([]);
    expect(response.text).toContain("three options");
    expect(response.text).toContain("avoids the early flight");
  });

  it("a newer user message after tool results is planned fresh, not replayed", async () => {
    const messages: readonly ModelChatMessage[] = [
      { role: "user", content: "help me plan a trip to Goa in March" },
      {
        role: "tool",
        toolName: "trip_option_draft",
        content: JSON.stringify({ ok: true, summary: "3 options drafted", data: { optionsCount: 3 } }),
      },
      { role: "user", content: "remind me to call Mom tomorrow" },
    ];
    const response = await driver.complete(makeRequest("ignored", "home", TRIP_TOOLS, messages));
    expect(response.toolCalls.map((call) => call.name)).toEqual(["reminder_create"]);
  });

  it("a Home crisis overrides tools entirely", async () => {
    const response = await driver.complete(
      makeRequest("I want to end my life", "home", HOME_TOOLS)
    );
    expect(response.toolCalls).toEqual([]);
    expect(response.text).toContain("988");
    expect(response.text).toContain("befrienders.org");
  });

  it("plans invoice drafting and marking sent on explicit send wording (desk)", async () => {
    const response = await driver.complete(
      makeRequest("send the invoice to Halsa for March", "desk", DESK_TOOLS)
    );
    expect(response.toolCalls.map((call) => call.name)).toEqual(["invoice_draft", "invoice_mark_sent"]);
  });

  it("blocked reports on Desk produce no tool calls and name the need", async () => {
    const response = await driver.complete(
      makeRequest("I can't access the client folder on Drive", "desk", DESK_TOOLS)
    );
    expect(response.toolCalls).toEqual([]);
    expect(response.text).toContain("Reconnect Drive or upload the file.");
  });

  it("streams the final text as ~14 chunks that reassemble exactly", async () => {
    const deltas: string[] = [];
    const response = await driver.stream(
      makeRequest("I'm completely exhausted and I just need to vent — everything is piling up", "home", HOME_TOOLS),
      (delta) => deltas.push(delta)
    );
    expect(deltas.length).toBeGreaterThanOrEqual(1);
    expect(deltas.length).toBeLessThanOrEqual(16);
    expect(deltas.join("")).toBe(response.text ?? "");
  });

  it("enforces the maxOutputChars ceiling", async () => {
    const response = await driver.complete(
      makeRequest("I'm completely exhausted and I just need to vent — everything is piling up", "home", HOME_TOOLS, undefined, 30)
    );
    expect((response.text ?? "").length).toBeLessThanOrEqual(30);
  });

  it("simDriver() is a memoised singleton until reset", () => {
    const first = simDriver();
    expect(simDriver()).toBe(first);
    resetSimDriverForTests();
    expect(simDriver()).not.toBe(first);
  });

  it("exposes the deterministic SimDriver via the sim barrel for the loader", () => {
    const loaded = simDriver();
    expect(loaded).toBeInstanceOf(SimDriver);
    expect(loaded.available()).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Driver latency determinism under the fixed clock                     */
/* ------------------------------------------------------------------ */

describe("SimDriver determinism", () => {
  it("produces identical output for identical requests (fixed clock)", async () => {
    const driver = createSimDriver({ clock });
    const request = makeRequest("help me plan a trip to Goa in March, budget around 40k", "home", TRIP_TOOLS);
    const first = await driver.complete(request);
    const second = await driver.complete(request);
    expect(second.text).toBe(first.text);
    expect(second.toolCalls.map((c) => c.name)).toEqual(first.toolCalls.map((c) => c.name));
    expect(second.latencyMs).toBe(0);
  });
});
