/**
 * SelfImpulse OS — model/sim/lexicon
 *
 * The vocabulary halves of the two sealed agents. HOME_TOKENS covers the
 * private life engine (family, trips, health, money, feelings); DESK_TOKENS
 * covers the work execution engine (clients, invoices, code, deadlines).
 *
 * The sim brain is fully deterministic: lexicons are static word/phrase lists
 * and `scoreTokens` is a pure function of (text, tokens) — no randomness,
 * no network, no clocks. `wrongspace.ts` feeds both lists to guess which
 * space a message belongs to; `intents.ts` uses them only for tie-breaks.
 */

/** Vocabulary of the Home space (private life engine). ~120 entries. */
export const HOME_TOKENS: readonly string[] = [
  // Family & people
  "family", "mom", "mum", "mother", "mommy", "dad", "father", "papa",
  "sister", "brother", "son", "daughter", "wife", "husband", "partner",
  "grandma", "grandpa", "grandmother", "grandfather", "cousin",
  "aunt", "aunty", "uncle", "niece", "nephew", "in-laws",
  "mother-in-law", "father-in-law", "babysitter", "nanny",
  // Milestones & occasions
  "birthday", "anniversary", "wedding", "engagement", "funeral",
  "graduation", "baby shower", "date night",
  // Travel
  "trip", "vacation", "holiday", "flight", "flights", "layover",
  "red-eye", "hotel", "hostel", "resort", "itinerary", "packing",
  "suitcase", "visa", "passport", "boarding", "check-in", "getaway",
  // Inner life
  "journal", "diary", "mood", "moods", "feelings", "therapy",
  "therapist", "counselor", "vent", "venting",
  // Health
  "doctor", "dentist", "lab", "labs", "lab report", "blood work",
  "results", "prescription", "meds", "medication", "dosage",
  "checkup", "symptoms", "fever", "migraine", "vaccination",
  "appointment",
  // Money (personal)
  "bill", "bills", "rent", "mortgage", "utility", "utilities",
  "subscription", "subscriptions", "groceries", "budget", "savings",
  "insurance", "claim", "premium", "refund", "emi", "tax",
  // Warm life
  "gift", "gifts", "presents", "party", "dinner", "brunch",
  "movie", "picnic", "cook", "recipe", "leftovers",
  // Rest & body
  "sleep", "insomnia", "nap", "rest", "walk", "gym", "yoga",
  "meditation",
  // Feeling words
  "tired", "exhausted", "stressed", "overwhelmed", "anxious",
  "lonely", "sad", "drained", "burnt out", "miss", "love",
  "home", "kids", "school", "homework", "pickup", "neighbours",
  "neighbors", "flowers",
];

/** Vocabulary of the Desk space (work execution engine). ~120 entries. */
export const DESK_TOKENS: readonly string[] = [
  // Clients & accounts
  "client", "clients", "customer", "customers", "account",
  "vendor", "stakeholder", "lead", "leads", "contact", "contacts",
  // Money (work)
  "invoice", "invoices", "invoicing", "payment", "receivable",
  "receivables", "billing", "quote", "estimate", "purchase order",
  "net-30", "outstanding", "overdue",
  // Deals & paper
  "proposal", "contract", "contracts", "agreement", "renewal",
  "nda", "terms", "negotiation", "sow",
  // Delivery
  "deadline", "due", "milestone", "milestones", "deliverable",
  "deliverables", "eta",
  // Engineering
  "sprint", "standup", "backlog", "kanban", "board", "ticket",
  "tickets", "issue", "issues", "epic", "blocker", "blocked",
  "bug", "regression", "hotfix", "pr", "prs", "pull request",
  "merge", "rebase", "code review", "ci", "deploy", "deployment",
  "staging", "production", "release", "rollback",
  // Sheets
  "spreadsheet", "sheet", "excel", "workbook", "formula",
  "sum", "total", "totals", "column", "row", "pivot", "vlookup",
  "cell", "range", "chart", "filter", "reconcile",
  // Research & writing
  "research", "sources", "citation", "citations", "competitive",
  "market", "benchmark", "dataset", "report", "summary", "brief",
  "memo", "deck", "slides", "presentation",
  // Comms
  "email", "emails", "inbox", "thread", "reply", "forward",
  "attachment", "slack", "ping", "dm", "follow-up", "nudge",
  // Meetings
  "meeting", "meetings", "agenda", "minutes", "action items",
  "recording", "invite", "calendar", "sync", "all-hands",
  "workshop", "demo", "kickoff", "1:1",
  // Ops
  "template", "playbook", "sop", "runbook", "wiki", "documentation",
  "onboarding", "offboarding", "handover", "timesheet", "payroll",
  "expense", "forecast",
  // Status
  "status", "update", "progress", "roadmap", "okr", "kpi",
  "metrics", "dashboard", "week in review", "ship status",
  // Work units
  "task", "tasks", "todo", "to-do", "assign", "priority", "urgent",
  "escalate", "wip",
];

/** Result of scoring one text against one lexicon. */
export interface TokenScore {
  /** Tokens (lowercase, as listed) that hit the text. */
  readonly hits: readonly string[];
  /** 0..1 mix of hit density and hit rate; 0 when nothing hit. */
  readonly score: number;
}

/**
 * Score a text against a token list: single-word tokens match whole words,
 * phrase tokens ("date night") match as substrings. The score blends a hit
 * DENSITY term (capped at 8 hits) with the hit RATE (hits / lexicon size),
 * so long texts do not drown short ones and bigger lexicons do not lose to
 * smaller ones. Pure and deterministic.
 */
export function scoreTokens(text: string, tokens: readonly string[]): TokenScore {
  const lower = text.toLowerCase();
  // Keep apostrophes and hyphens inside words ("don't", "follow-up").
  const words = new Set(
    lower
      .split(/[^a-z0-9'’-]+/)
      .filter((word) => word.length > 0)
  );
  const hits: string[] = [];
  for (const token of tokens) {
    const hit = token.includes(" ")
      ? lower.includes(token)
      : words.has(token);
    if (hit) hits.push(token);
  }
  if (hits.length === 0) return { hits: [], score: 0 };
  const hitRate = hits.length / tokens.length;
  const density = Math.min(1, hits.length / 8);
  const score = 0.6 * density + 0.4 * hitRate;
  // Round to 3 decimals so numbers stay stable for display / tests.
  return { hits, score: Math.round(score * 1000) / 1000 };
}
