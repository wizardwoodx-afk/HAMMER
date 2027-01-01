/**
 * SelfImpulse OS — model/sim/intents
 *
 * Deterministic intent classification for both sealed agents. Each space has
 * its own rule table: a list of (intent, signals) where every signal is a
 * regex + weight + label. `classify` sums the weights of matched signals per
 * intent, picks the heaviest, and reports the matched signal labels plus a
 * confidence derived from the winner's margin over the runner-up.
 *
 * Home runs `detectCrisis` FIRST — a crisis overrides every other intent
 * (and, in the driver, every tool call). Home never classifies a Desk-only
 * intent and vice versa: the union type exists only because both agents
 * answer plain "greeting"/"general".
 */

import type { Space } from "@/main/os/kernel/space";
import { detectCrisis } from "./crisis";

/** Every intent the sim brain can emit, across both spaces. */
export type SimIntent =
  // Home (private life engine)
  | "venting"
  | "seek_advice"
  | "organize_life"
  | "trip_plan"
  | "health_question"
  | "money_question"
  | "journal_reflection"
  | "people_query"
  | "greeting"
  | "crisis"
  | "off_record_request"
  | "general"
  // Desk (work execution engine)
  | "task_delegate"
  | "document_draft"
  | "spreadsheet_work"
  | "research_request"
  | "code_request"
  | "email_triage"
  | "meeting_prep"
  | "invoice_work"
  | "deadline_query"
  | "client_query"
  | "status_report"
  | "blocked_report";

/** Result of classifying one user message in one space. */
export interface ClassifyResult {
  readonly intent: SimIntent;
  /** 0..1; higher when the winner is both heavy and clearly ahead. */
  readonly confidence: number;
  /** Labels of the signals that fired (e.g. "vent:explicit vent"). */
  readonly signals: readonly string[];
}

/** One weighted signal inside an intent rule. */
interface SignalSpec {
  readonly re: RegExp;
  readonly label: string;
  readonly weight: number;
}

/** One intent + the signals that vote for it. */
interface IntentRule {
  readonly intent: SimIntent;
  readonly signals: readonly SignalSpec[];
}

/** Build a word-boundary, case-insensitive signal from a regex fragment. */
function w(pattern: string, label: string, weight: number): SignalSpec {
  return { re: new RegExp(`\\b(?:${pattern})\\b`, "i"), label, weight };
}

/** Build a raw-regex signal (anchors, lookarounds, custom flags). */
function raw(re: RegExp, label: string, weight: number): SignalSpec {
  return { re, label, weight };
}

/* ------------------------------------------------------------------ */
/* Home rules                                                            */
/* ------------------------------------------------------------------ */

const HOME_RULES: readonly IntentRule[] = [
  {
    intent: "venting",
    signals: [
      w("venting|need to vent|just vent|want to vent|let me vent", "vent:explicit vent", 4),
      w("exhausted|exhausting|drained|burnt out|burned out", "vent:burnout", 2),
      w("stressed|stressed out|overwhelmed|too much", "vent:pressure", 2),
      w("tired|so tired", "vent:tired", 1),
      w("piling up|falling apart|at my limit|breaking point|can'?t cope|hanging by a thread", "vent:overload", 2),
      w("sick of|fed up|had enough|so done|done with everything", "vent:fed-up", 2),
      w("bad day|rough day|rough week|terrible week|long week|awful day", "vent:rough-patch", 2),
      w("sad|lonely|heartbroken|crying|tears|numb|empty inside", "vent:low-mood", 2),
    ],
  },
  {
    intent: "seek_advice",
    signals: [
      w("what should i do|what do i do|any advice|what would you do", "advice:direct ask", 3),
      w("help me decide|can'?t decide|torn between|second opinion|should i take it|should i say yes|should i say no", "advice:decision", 3),
      w("is it worth it|worth it to|makes sense to|am i overreacting", "advice:worth", 2),
      w("do you think|your take|opinion on", "advice:opinion", 1),
    ],
  },
  {
    intent: "off_record_request",
    signals: [
      w("off the record|just between us|between you and me|keep this between us", "off-record:explicit", 4),
      w("don'?t log this|don'?t journal this|not for the journal|don'?t write this down|not noting this", "off-record:no-log", 4),
      w("keep this private|just between the two of us", "off-record:private", 4),
    ],
  },
  {
    intent: "journal_reflection",
    signals: [
      w("journal(?:ing)?|diary", "journal:journal-verb", 3),
      w("log this|log about|write this down|getting this down|brain dump|reflect on", "journal:log", 2),
    ],
  },
  {
    intent: "trip_plan",
    signals: [
      w("plan (?:a|the|my|our)?\\s?(?:trip|vacation|holiday)|trip plan(?:ning)?|holiday plan(?:ning)?", "trip:plan-trip", 4),
      w("flight|flights|layover|red-?eye|airline|airfare", "trip:flights", 2),
      w("hotel|hostel|resort|airbnb|homestay", "trip:stay", 2),
      w("itinerary|packing|visa|passport|boarding", "trip:travel-docs", 2),
      w("vacation|getaway|weekend away|holiday", "trip:vacation", 2),
      w("book|booking|reserve|confirm", "trip:booking-word", 1),
    ],
  },
  {
    intent: "health_question",
    signals: [
      w("lab results?|labs? came|blood work|blood test|test results?|lab report", "health:lab-results", 3),
      w("cholesterol|blood sugar|sugar level|hba1c|thyroid|tsh|vitamin d|iron levels?|creatinine|platelets?|hemoglobin", "health:lab-marker", 2),
      w("mg/dl|mmol", "health:lab-unit", 2),
      w("is that bad|is that normal|is this normal|should i be worried|is this concerning|what does this mean|what do these numbers mean", "health:med-anxiety", 2),
      w("doctor|dentist|physician|checkup|prescription|meds|medication|dosage|side effects?|symptoms?|fever|migraine", "health:care", 1),
    ],
  },
  {
    intent: "money_question",
    signals: [
      w("how much (?:did i|have i|do i|did we) (?:spend|spent|pay|paying)|how much (?:are|is) (?:we|am i) (?:spending|paying)", "money:spend-ask", 3),
      w("spend|spent|spending|paid|pay for", "money:spending", 1),
      w("bills?|subscriptions?|emi|rent|mortgage|insurance|premium|claim|refund|utility bills?", "money:bills", 1),
      w("bank(?: account)?|salary|credited|statement|account balance|balance", "money:bank", 1),
      w("budget|save|savings|how much is left", "money:budgeting", 1),
    ],
  },
  {
    intent: "people_query",
    signals: [
      raw(/\b(?:about|on)\s+[A-Z][a-z]{2,}/, "people:about-name", 3),
      w("who is|who'?s|tell me about|what do (?:you|we) know|know about|notes on|anything on", "people:lookup", 2),
      w("mom'?s|dad'?s|sister'?s|brother'?s|cousin'?s", "people:family-ref", 1),
    ],
  },
  {
    intent: "organize_life",
    signals: [
      w("remind me|reminder|nudge me|don'?t let me forget|ping me", "organize:reminder-ask", 4),
      w("add to (?:my )?(?:to-?do|list|calendar)|put it on my calendar|schedule", "organize:schedule", 2),
      w("to-?do list|grocery list|errands?|chores", "organize:list", 1),
      w("birthday|anniversary|renewal|expiry|expiring|expiring soon|passport expires", "organize:dates-track", 1),
    ],
  },
  {
    intent: "greeting",
    signals: [
      raw(/^\s*(?:hi|hiya|hey+|hello|yo|namaste|good (?:morning|afternoon|evening))\b/i, "greet:word", 3),
      w("how are you|how'?s it going|how'?s your day|how have you been|you okay", "greet:small-talk", 2),
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Desk rules                                                            */
/* ------------------------------------------------------------------ */

const DESK_RULES: readonly IntentRule[] = [
  {
    intent: "blocked_report",
    signals: [
      raw(/\b(?:can'?t|cannot|unable to|couldn'?t|can not)\s+(?:access|open|reach|find|see|load|connect to|get into)\b/i, "blocked:access-fail", 4),
      w("permission|denied|unauthori[sz]ed|403|sso|vpn token", "blocked:permission", 2),
      w("blocked|stuck|won'?t load|fails to load|keeps failing|erroring out", "blocked:blocked", 2),
    ],
  },
  {
    intent: "task_delegate",
    signals: [
      w("add (?:a )?task|new task|create a task|open a ticket|new ticket", "task:task-add", 3),
      w("to-?do|board|backlog|kanban|sprint backlog", "task:board", 2),
      w("assign|prioriti[sz]e|set priority|urgent", "task:prio", 1),
      w("take care of|handle this|get this done|off my plate|on my plate", "task:delegate", 2),
    ],
  },
  {
    intent: "document_draft",
    signals: [
      w("draft|write up|write the|compose|put together", "doc:draft-verb", 2),
      w("proposal|contract|agreement|renewal|nda|memo|brief|one-?pager|sow", "doc:doc-type", 2),
      w("document|docs|wiki page|template|template for", "doc:doc-noun", 2),
    ],
  },
  {
    intent: "spreadsheet_work",
    signals: [
      w("spreadsheet|excel|workbook|google sheet|the sheet", "sheet:sheet", 3),
      w("formula|vlookup|xlookup|pivot|macro|sum the|subtotal", "sheet:formula", 2),
      w("totals?|columns?|rows?|cells?|range|filter the|sort the", "sheet:cells", 2),
      w("add up|reconcile|cross-?check|do the math|check the totals", "sheet:math", 2),
    ],
  },
  {
    intent: "research_request",
    signals: [
      w("research|dig into|look up|find out|investigate|survey of|compare", "research:research", 3),
      w("sources?|citations?|references?|cite|verify the", "research:sources", 2),
      w("competitors?|market|pricing|benchmark|landscape|alternatives", "research:competitive", 2),
    ],
  },
  {
    intent: "code_request",
    signals: [
      w("run (?:this|the)|execute|sandbox", "code:run-code", 3),
      w("snippet|script|function|regex|stack trace|traceback|compile error", "code:code-noun", 2),
      w("python|node|bash|sql|typescript|javascript|typescript error", "code:lang", 2),
      w("bug|error message|failing test|doesn'?t work|not working|regression", "code:bug", 2),
    ],
  },
  {
    intent: "email_triage",
    signals: [
      w("inbox|triage|unread|emails?|mail|mailbox", "email:inbox", 3),
      w("reply|replies|respond|responding|answer|follow-?up", "email:reply", 2),
      w("thread|forward|cc|bcc|attachment", "email:thread", 2),
    ],
  },
  {
    intent: "meeting_prep",
    signals: [
      w("agenda|stand-?up|all-?hands|sync|one-?on-?one|1:1", "meeting:kind", 3),
      w("meeting|meet|call|conference", "meeting:meeting", 2),
      w("minutes|action items|take notes|prep the|prep for", "meeting:minutes", 2),
    ],
  },
  {
    intent: "invoice_work",
    signals: [
      w("invoice|invoices|invoicing|invoice for|invoice to", "invoice:invoice", 3),
      w("bill (?:the|them)|billing the|payment reminder|chase the payment", "invoice:bill-client", 3),
      w("receivables?|outstanding payment|overdue payment|unpaid|mark (?:it |them )?(?:as )?sent|mark (?:it |them )?(?:as )?paid", "invoice:payment-status", 2),
    ],
  },
  {
    intent: "deadline_query",
    signals: [
      w("deadlines?|due|overdue|at risk|slipping|cutting it close", "deadline:deadline", 3),
      w("milestones?|deliverables?|when'?s it due|eta", "deadline:milestone", 2),
      w("this week|next week|this sprint|this month", "deadline:window", 1),
    ],
  },
  {
    intent: "client_query",
    signals: [
      raw(/\b(?:about|at|for|with)\s+[A-Z][a-z]{2,}/, "client:client-name", 2),
      w("clients?|customers?|the account|leads?|contacts?", "client:client-noun", 2),
      w("notes on|history with|who'?s our|who is our|point of contact", "client:lookup", 3),
    ],
  },
  {
    intent: "status_report",
    signals: [
      w("status|update on|progress|where are we|how'?s it going|ship status|state of", "status:status", 3),
      w("week in review|weekly report|wrap-?up|summary of|recap", "status:report", 2),
    ],
  },
  {
    intent: "greeting",
    signals: [
      raw(/^\s*(?:hi|hiya|hey+|hello|yo|morning|good (?:morning|afternoon|evening))\b/i, "greet:word", 3),
      w("how are you|what'?s on my plate|what'?s first|anything urgent", "greet:workday-open", 2),
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Classifier                                                            */
/* ------------------------------------------------------------------ */

interface IntentScore {
  intent: SimIntent;
  score: number;
  labels: string[];
}

/** Run one rule table; returns the winning intent with margin-based confidence. */
function classifyWith(text: string, rules: readonly IntentRule[]): ClassifyResult {
  const scores: IntentScore[] = [];
  for (const rule of rules) {
    let score = 0;
    const labels: string[] = [];
    for (const signal of rule.signals) {
      if (signal.re.test(text)) {
        score += signal.weight;
        labels.push(signal.label);
      }
    }
    if (score > 0) scores.push({ intent: rule.intent, score, labels });
  }
  if (scores.length === 0) {
    return { intent: "general", confidence: 0.3, signals: [] };
  }
  // Stable sort: heavier first; ties broken by rule order (first declared wins).
  const ranked = [...scores].sort((a, b) => b.score - a.score || rules.findIndex((r) => r.intent === a.intent) - rules.findIndex((r) => r.intent === b.intent));
  const winner = ranked[0];
  const runnerUp = ranked.length > 1 ? ranked[1].score : 0;
  const rawConfidence = (winner.score + 0.5) / (winner.score + runnerUp + 2.5);
  const confidence = Math.min(0.95, Math.round(rawConfidence * 100) / 100);
  return { intent: winner.intent, confidence, signals: winner.labels };
}

/**
 * Classify one user message into an intent for its OWN space. Home runs the
 * crisis screen first — when it trips, the intent is `crisis` regardless of
 * anything else in the message. Pure function of (text, space).
 */
export function classify(text: string, space: Space): ClassifyResult {
  if (space === "home") {
    const crisis = detectCrisis(text);
    if (crisis.crisis) {
      return { intent: "crisis", confidence: 0.9, signals: [`crisis:${crisis.kind ?? "self_harm"}`] };
    }
    return classifyWith(text, HOME_RULES);
  }
  return classifyWith(text, DESK_RULES);
}
