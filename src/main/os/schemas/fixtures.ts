/**
 * SelfImpulse OS — schemas/fixtures
 *
 * Deterministic, realistic fixture builders for every entity of BOTH spaces.
 * Determinism strategy (all three levers documented, none accidental):
 *
 *   - RNG: mulberry32 seeded from `opts.seed` (default 42) mixed with a
 *     per-builder call counter, so every call yields fresh-but-reproducible
 *     values; the full sequence is identical on every run.
 *   - Rotation: each builder walks a curated array (people 'Amara', 'Dad',
 *     'Priya', 'Jonas'…; clients 'Northwind Studios', 'Halcyon Labs',
 *     'Brightpath'…; trips 'Kyoto in spring', 'Coastal road trip'…) by its
 *     call counter — consecutive calls are always varied, never duplicated.
 *   - Clock: `fixedClock('2027-01-04T09:00:00.000Z')` by default; pass
 *     `opts.at` to shift the entire fixture's "now".
 *
 * Every builder validates its own output against the entity's zod schema via
 * `parseWith` and throws `OsError('schema_invalid')` if the fixture drifted —
 * fixtures can never silently violate the data model. Entity ids are minted
 * with `newId.*` (contract rule: no hand-rolled randomness for ids), so equal
 * content across two deterministic calls still gets fresh ids.
 */

import { createHash } from "node:crypto";

import { fixedClock, isoPlusDays, type Clock } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import type { Space } from "@/main/os/kernel/space";
import { parseWith } from "./zod";
import {
  zApprovalRecord,
  zAuditEntry,
  zCheckpointRecord,
  zConnection,
  zConversation,
  zFileRecord,
  zMemoryRecord,
  zMemoryWriteProposal,
  zMessage,
  zNotificationRecord,
  zOsUser,
  zScheduleRecord,
  zTaskRecord,
} from "./zod";
import type {
  ApprovalRecord,
  AuditEntry,
  CheckpointRecord,
  Connection,
  Conversation,
  FileRecord,
  MemoryRecord,
  MemoryWriteProposal,
  Message,
  NotificationRecord,
  OsUser,
  ScheduleRecord,
  TaskRecord,
} from "./shared";
import {
  zBill,
  zGoal,
  zHealthRecord,
  zJournalEntry,
  zMoment,
  zPerson,
  zReminder,
  zTrip,
  zVaultDoc,
} from "./home";
import type { Bill, Goal, HealthRecord, JournalEntry, Moment, Person, Reminder, Trip, VaultDoc } from "./home";
import {
  zClient,
  zCodeRun,
  zDeadline,
  zDocument,
  zEmailThread,
  zInvoice,
  zMeeting,
  zProject,
  zResearchReport,
  zSpreadsheet,
  zTemplate,
} from "./desk";
import type {
  Client,
  CodeRun,
  Deadline,
  Document,
  EmailThread,
  Invoice,
  Meeting,
  Project,
  ResearchReport,
  Spreadsheet,
  Template,
} from "./desk";

/* ---------------------------------------------------------------- */
/* Fixture machinery                                                 */
/* ---------------------------------------------------------------- */

/** Options every fixture builder accepts. */
export interface FixtureOpts {
  /** Seed for the deterministic RNG — default 42. */
  seed?: number;
  /** ISO instant that becomes the fixture's "now" (clock override). */
  at?: string;
  /** userId stamped onto the fixture (defaults to a shared fixture user). */
  userId?: string;
  /** Space stamped on shared-entity fixtures (space-specific builders pin it). */
  space?: Space;
}

/** Default seed — the answer, obviously. */
const DEFAULT_SEED = 42;

/** The default fixture clock: Monday morning, 2027-01-04, 09:00 UTC. */
const DEFAULT_FIXTURE_CLOCK: Clock = fixedClock("2027-01-04T09:00:00.000Z");

/** Default fixture user (random id, stable per module load). */
const DEFAULT_FIXTURE_USER_ID = newId.userId();

/** Per-builder call counters driving rotation + RNG mixing. */
let counters: Record<string, number> = {};

/**
 * mulberry32 — tiny, fast, good-enough seeded PRNG (period 2^32). Written here
 * so fixtures (and any module importing it) never touch Math.random.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mix a seed with a call counter so successive calls differ deterministically. */
function mixSeed(seed: number, seq: number): number {
  return (seed + seq * 0x9e3779b9) >>> 0;
}

/** Reset all per-builder rotation counters (used by tests pinning determinism). */
export function resetFixtureSequence(): void {
  counters = {};
}

/** Resolve one builder invocation: counter, seeded RNG, clock, user, space. */
function ctxOf(opts: FixtureOpts | undefined, key: string): {
  seq: number;
  rng: () => number;
  clock: Clock;
  now: string;
  userId: string;
  space: Space;
} {
  const o = opts ?? {};
  counters[key] = (counters[key] ?? 0) + 1;
  const seq = counters[key];
  const rng = mulberry32(mixSeed(o.seed ?? DEFAULT_SEED, seq));
  const clock = o.at ? fixedClock(o.at) : DEFAULT_FIXTURE_CLOCK;
  return {
    seq,
    rng,
    clock,
    now: clock.iso(),
    userId: o.userId ?? DEFAULT_FIXTURE_USER_ID,
    space: o.space ?? "home",
  };
}

/** Rotate deterministically through a curated array (never repeats back-to-back). */
function rotate<T>(seq: number, arr: readonly T[]): T {
  return arr[(seq - 1) % arr.length];
}

/** Pick one element with the RNG (secondary variety, not guaranteed distinct). */
function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

/** Inclusive integer in [min, max]. */
function pickInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/** True with probability p. */
function chance(rng: () => number, p: number): boolean {
  return rng() < p;
}

/** Round to 2 decimals — money never carries float dust. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Deterministic lowercase hex string of `n` chars. */
function hex(rng: () => number, n: number): string {
  const digits = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < n; i += 1) out += digits[Math.floor(rng() * 16) % 16];
  return out;
}

/** Deterministic sealed-envelope placeholder: `enc.v1.gcm.<tag>.<hex>`. */
function envelope(rng: () => number, tag: string): string {
  return `enc.v1.gcm.${tag}.${hex(rng, 48)}`;
}

/** Calendar day `YYYY-MM-DD` at `offsetDays` from the base instant. */
function dayStr(baseIso: string, offsetDays: number): string {
  return isoPlusDays(baseIso, offsetDays).slice(0, 10);
}

/** Deterministic sha-256 hex of stable inputs (approval args hash). */
function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Pick a sub-list of unique elements (curated tag/idea pools). */
function pickSome<T>(rng: () => number, arr: readonly T[], count: number): T[] {
  const pool = [...arr];
  const out: T[] = [];
  for (let i = 0; i < count && pool.length > 0; i += 1) {
    const idx = Math.floor(rng() * pool.length) % pool.length;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

/* ---------------------------------------------------------------- */
/* HOME — curated content pools                                       */
/* ---------------------------------------------------------------- */

const HOME_PEOPLE = [
  { name: "Amara", kind: "friend", birthday: "1989-06-02" },
  { name: "Dad", kind: "family", birthday: "1957-03-14" },
  { name: "Priya", kind: "friend", birthday: null },
  { name: "Jonas", kind: "colleague_personal", birthday: "1991-11-08" },
  { name: "Mira", kind: "partner", birthday: "1990-09-21" },
  { name: "Uncle Ted", kind: "family", birthday: null },
] as const;

const GIFT_IDEAS = [
  "Blue Note vinyl reissue",
  "Handwritten recipe zine",
  "Ceramic pour-over set",
  "Lisboa city guidebook",
  "Wool hiking socks",
] as const;

const PERSON_TAGS = ["close", "book-club", "running-buddy", "neighbors", "childhood"] as const;

const IMPORTANT_DATE_LABELS = ["Anniversary", "Moved cities", "Finished first 10k", "Started new job"] as const;

const JOURNAL_TITLES = ["Tuesday miles", "A good slow morning", "Boundary notes", null, "Week in review"] as const;

const JOURNAL_TAGS = ["running", "sleep", "family", "work-boundary", "reading"] as const;

const TRIP_TITLES = ["Kyoto in spring", "Coastal road trip", "Lisbon in late autumn", "Dolomites hut-to-hut"] as const;

const TRIP_STATUSES = ["planning", "booked", "idea", "planning", "booked", "done"] as const;

const TRIP_OPTION_LABELS = ["Direct routing", "Budget routing with one stop"] as const;

const TRIP_ITEM_LABELS = [
  "Fushimi Inari at dawn",
  "Nishiki market walk",
  "Cliff road: Mira to Sagres",
  "Ridge hike to the next hut",
  "Pastel de nata crawl",
] as const;

const BOOKING_REFS = ["LH712", "BA1172", "ICE 504", "A-OK56", "Pension Aurora"] as const;

const HEALTH_KIND_TITLES = [
  { kind: "lab_report", title: "Lipid panel — annual check" },
  { kind: "appointment", title: "GP check-in — Dr. Okafor" },
  { kind: "medicine", title: "Iron supplement refill" },
  { kind: "vitals", title: "Resting heart rate trend" },
  { kind: "note", title: "Sleep quality note" },
] as const;

const DOCTOR_QUESTIONS = [
  "Is the ferritin trend since 2026 anything to act on?",
  "Should the dosage change with the new lab values?",
  "Which of these supplements are actually evidence-backed?",
] as const;

const HEALTH_NEXT_STEPS = [
  "Book the follow-up ultrasound",
  "Repeat panel in three months",
  "Email the clinic for the referral letter",
] as const;

const HOME_BILLS = [
  { name: "Electricity — Verbund", value: 63.4, dueIn: 9, status: "upcoming", recurrence: "monthly", source: "bank_readonly", paid: false },
  { name: "Internet — Magenta", value: 34.99, dueIn: 5, status: "auto", recurrence: "monthly", source: "bank_readonly", paid: false },
  { name: "Dentist — cleaning", value: 95, dueIn: 14, status: "upcoming", recurrence: "once", source: "manual", paid: false },
  { name: "Liability insurance", value: 189, dueIn: 80, status: "upcoming", recurrence: "yearly", source: "manual", paid: false },
  { name: "Gym membership", value: 29.9, dueIn: 3, status: "paid", recurrence: "monthly", source: "bank_readonly", paid: true },
  { name: "Streaming bundle", value: 12.99, dueIn: -12, status: "overdue", recurrence: "monthly", source: "bank_readonly", paid: false },
] as const;

const VAULT_DOCS = [
  { kind: "id", title: "Austrian passport", mime: "application/pdf", tags: ["travel"] },
  { kind: "insurance", title: "Haftpflicht policy 2026", mime: "application/pdf", tags: ["insurance"] },
  { kind: "receipt", title: "Laptop purchase receipt", mime: "image/jpeg", tags: ["taxes", "hardware"] },
  { kind: "warranty", title: "Espresso machine warranty", mime: "application/pdf", tags: ["kitchen"] },
  { kind: "medical", title: "Vaccination booklet scan", mime: "image/png", tags: ["health"] },
  { kind: "tax", title: "2026 tax folder", mime: "application/zip", tags: ["taxes"] },
  { kind: "legal", title: "Rental contract", mime: "application/pdf", tags: ["apartment"] },
  { kind: "other", title: "Music gear inventory", mime: "text/markdown", tags: ["inventory"] },
] as const;

const REMINDER_BLIND_LABELS = ["Personal reminder", "Private item", "Home task", "Family follow-up"] as const;

const REMINDER_RECURRENCES = ["once", "daily", "weekly", "monthly", "yearly", null] as const;

const HOME_GOALS = [
  { title: "Run a 10k under 55:00", target: "55:00 at the April time trial", by: "by the April time trial" },
  { title: "Conversational Japanese (A2)", target: "Hold a 10-minute café conversation", by: "by autumn" },
  { title: "Sleep 7.5h on weekdays", target: "Weekly average ≥ 7h 30m", by: null },
  { title: "Film photography basics", target: "One developed roll per month", by: "by summer" },
] as const;

const GOAL_STATUSES = ["active", "active", "paused", "achieved", "dropped"] as const;

const GOAL_PROGRESS_NOTES = [
  "Three 5k runs this week — legs feel good",
  "Held a 4-minute conversation at the café",
  "Average sleep 7h 12m — trending up",
  "Developed the Fomapan roll from January",
] as const;

const MOMENT_KINDS = ["vent", "reflection", "off_record", "milestone"] as const;

/* ---------------------------------------------------------------- */
/* HOME — builders                                                    */
/* ---------------------------------------------------------------- */

/** Deterministic realistic `Person` (Amara → Dad → Priya → Jonas → …). */
export function homeFixturePerson(opts: FixtureOpts = {}): Person {
  const { seq, rng, now, userId } = ctxOf(opts, "person");
  const base = rotate(seq, HOME_PEOPLE);
  const person: Person = {
    id: newId.personId(),
    userId,
    space: "home",
    kind: base.kind,
    name: base.name,
    birthday: base.birthday,
    notesEnc: envelope(rng, "person-notes"),
    importantDates: [
      {
        label: rotate(seq, IMPORTANT_DATE_LABELS),
        date: dayStr(now, -pickInt(rng, 30, 900)),
      },
    ],
    giftIdeas: pickSome(rng, GIFT_IDEAS, pickInt(rng, 1, 2)),
    doNotBringUp: chance(rng, 0.3),
    tags: pickSome(rng, PERSON_TAGS, pickInt(rng, 1, 2)),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zPerson, person);
}

/** Deterministic realistic `JournalEntry` with rotating mood/energy/tags. */
export function homeFixtureJournalEntry(opts: FixtureOpts = {}): JournalEntry {
  const { rng, now, userId } = ctxOf(opts, "journal");
  const entry: JournalEntry = {
    id: newId.journalId(),
    userId,
    space: "home",
    mood: pick(rng, ["low", "flat", "ok", "good", "great", null]),
    energy: chance(rng, 0.8) ? pickInt(rng, 1, 5) : null,
    textEnc: envelope(rng, "journal"),
    title: pick(rng, JOURNAL_TITLES),
    createdAt: now,
    tags: pickSome(rng, JOURNAL_TAGS, pickInt(rng, 1, 2)),
  };
  return parseWith(zJournalEntry, entry);
}

/** Deterministic realistic `Trip` (Kyoto in spring → Coastal road trip → …). */
export function homeFixtureTrip(opts: FixtureOpts = {}): Trip {
  const { seq, rng, now, userId } = ctxOf(opts, "trip");
  const title = rotate(seq, TRIP_TITLES);
  const windowStart = isoPlusDays(now, pickInt(rng, 30, 120));
  const windowEnd = isoPlusDays(windowStart, pickInt(rng, 4, 9));
  const trip: Trip = {
    id: newId.tripId(),
    userId,
    space: "home",
    title,
    status: rotate(seq, TRIP_STATUSES),
    windowStart,
    windowEnd,
    budget: { currency: "EUR", amount: round2(pickInt(rng, 600, 2600)) },
    options: [
      {
        label: "Direct routing",
        estimate: { currency: "EUR", amount: round2(pickInt(rng, 900, 1500)) },
        pros: ["Land rested", "One booking to manage"],
        cons: ["€180 more expensive"],
        flightAvoidsEarly: false,
      },
      {
        label: "Budget routing with one stop",
        estimate: { currency: "EUR", amount: round2(pickInt(rng, 500, 899)) },
        pros: ["Cheaper", "Long layover in a city worth seeing"],
        cons: ["6h layover", "Arrives past midnight"],
        flightAvoidsEarly: true,
      },
    ],
    itinerary: [
      {
        date: dayStr(windowStart, 0),
        items: [
          { time: "09:30", label: rotate(seq, TRIP_ITEM_LABELS), confirmed: true },
          { time: null, label: rotate(seq, [...TRIP_ITEM_LABELS].reverse()), confirmed: false },
        ],
      },
      {
        date: dayStr(windowStart, 1),
        items: [{ time: "14:00", label: pick(rng, TRIP_ITEM_LABELS), confirmed: chance(rng, 0.5) }],
      },
    ],
    bookings: [
      {
        ref: rotate(seq, BOOKING_REFS),
        kind: "flight",
        status: "pending_approval",
        price: { currency: "EUR", amount: round2(pickInt(rng, 180, 420)) },
        delayAlerts: true,
      },
      {
        ref: pick(rng, BOOKING_REFS),
        kind: "hotel",
        status: "booked",
        price: { currency: "EUR", amount: round2(pickInt(rng, 90, 260)) },
        delayAlerts: false,
      },
    ],
    companions: chance(rng, 0.5) ? [newId.personId()] : [newId.personId(), newId.personId()],
    notesEnc: envelope(rng, "trip-notes"),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zTrip, trip);
}

/** Deterministic realistic `HealthRecord` across all five kinds. */
export function homeFixtureHealthRecord(opts: FixtureOpts = {}): HealthRecord {
  const { seq, rng, now, userId } = ctxOf(opts, "health");
  const base = rotate(seq, HEALTH_KIND_TITLES);
  const record: HealthRecord = {
    id: newId.healthId(),
    userId,
    space: "home",
    kind: base.kind,
    occurredAt: isoPlusDays(now, -pickInt(rng, 7, 180)),
    title: base.title,
    dataEnc: envelope(rng, "health-data"),
    doctorQuestions: pickSome(rng, DOCTOR_QUESTIONS, pickInt(rng, 1, 2)),
    nextSteps: pickSome(rng, HEALTH_NEXT_STEPS, pickInt(rng, 1, 2)),
    followUpAt: chance(rng, 0.6) ? isoPlusDays(now, pickInt(rng, 10, 60)) : null,
    createdAt: now,
  };
  return parseWith(zHealthRecord, record);
}

/** Deterministic realistic `Bill` (utilities, insurance, dentist, overdue…). */
export function homeFixtureBill(opts: FixtureOpts = {}): Bill {
  const { seq, rng, now, userId } = ctxOf(opts, "bill");
  const base = rotate(seq, HOME_BILLS);
  const bill: Bill = {
    id: newId.billId(),
    userId,
    space: "home",
    name: base.name,
    amount: { currency: "EUR", value: base.value },
    dueAt: isoPlusDays(now, base.dueIn),
    status: base.status,
    recurrence: base.recurrence,
    paidAt: base.paid ? isoPlusDays(now, -2) : null,
    source: base.source,
    createdAt: now,
  };
  return parseWith(zBill, bill);
}

/** Deterministic realistic `VaultDoc` (passport, policies, receipts…). */
export function homeFixtureVaultDoc(opts: FixtureOpts = {}): VaultDoc {
  const { seq, rng, now, userId } = ctxOf(opts, "vaultDoc");
  const base = rotate(seq, VAULT_DOCS);
  const doc: VaultDoc = {
    id: newId.vaultDocId(),
    userId,
    space: "home",
    kind: base.kind,
    title: base.title,
    expiresAt: chance(rng, 0.4) ? isoPlusDays(now, pickInt(rng, 90, 400)) : null,
    fileRef: chance(rng, 0.75) ? newId.fileId() : null,
    mime: base.mime,
    sizeBytes: chance(rng, 0.9) ? pickInt(rng, 12_000, 4_800_000) : null,
    tags: pickSome(rng, base.tags, base.tags.length),
    createdAt: now,
  };
  return parseWith(zVaultDoc, doc);
}

/** Deterministic realistic `Reminder` with a content-blind lock-screen label. */
export function homeFixtureReminder(opts: FixtureOpts = {}): Reminder {
  const { seq, rng, now, userId } = ctxOf(opts, "reminder");
  const reminder: Reminder = {
    id: newId.reminderId(),
    userId,
    space: "home",
    labelBlind: rotate(seq, REMINDER_BLIND_LABELS),
    labelEnc: envelope(rng, "reminder-label"),
    dueAt: isoPlusDays(now, pickInt(rng, 1, 7)),
    recurrence: rotate(seq, REMINDER_RECURRENCES),
    quietHoursRespect: chance(rng, 0.7),
    doneAt: chance(rng, 0.2) ? isoPlusDays(now, -1) : null,
    createdAt: now,
  };
  return parseWith(zReminder, reminder);
}

/** Deterministic realistic `Goal` with gentle check-ins and a progress log. */
export function homeFixtureGoal(opts: FixtureOpts = {}): Goal {
  const { seq, rng, now, userId } = ctxOf(opts, "goal");
  const base = rotate(seq, HOME_GOALS);
  const goal: Goal = {
    id: newId.goalId(),
    userId,
    space: "home",
    title: base.title,
    target: base.target,
    by: base.by,
    checkIn: { enabled: true, cadenceDays: pick(rng, [7, 14, 30]), gentle: true },
    progressLog: [
      { at: isoPlusDays(now, -7), note: rotate(seq, GOAL_PROGRESS_NOTES) },
      { at: isoPlusDays(now, -14), note: pick(rng, GOAL_PROGRESS_NOTES) },
    ],
    status: rotate(seq, GOAL_STATUSES),
    createdAt: now,
  };
  return parseWith(zGoal, goal);
}

/** Deterministic realistic `Moment` (vent / reflection / off-record / milestone). */
export function homeFixtureMoment(opts: FixtureOpts = {}): Moment {
  const { seq, rng, now, userId } = ctxOf(opts, "moment");
  const kind = rotate(seq, MOMENT_KINDS);
  const moment: Moment = {
    id: newId.momentId(),
    userId,
    space: "home",
    at: now,
    kind,
    textEnc: envelope(rng, "moment"),
    offRecord: kind === "off_record",
    createdAt: now,
  };
  return parseWith(zMoment, moment);
}

/* ---------------------------------------------------------------- */
/* DESK — curated content pools                                       */
/* ---------------------------------------------------------------- */

const DESK_CLIENTS = [
  { name: "Northwind Studios", contact: "Ava Lindqvist", email: "ava@northwind.studio", tz: "Europe/Stockholm" },
  { name: "Halcyon Labs", contact: "Dr. Ines Mehta", email: "ines@halcyonlabs.io", tz: "Europe/Berlin" },
  { name: "Brightpath", contact: "Tomás Rivera", email: "tomas@brightpath.co", tz: "America/New_York" },
  { name: "Fjord Analytics", contact: "Kari Blom", email: "kari@fjordanalytics.no", tz: "Europe/Oslo" },
  { name: "Quill & Co", contact: "Marguerite Oduya", email: "marguerite@quillandco.com", tz: "Europe/London" },
] as const;

const CLIENT_STATUSES = ["active", "active", "paused", "active", "archived"] as const;

const CLIENT_PREFERENCES = [
  "prefers-brief-emails",
  "morning-calls-only",
  "no-pdf-attachments",
  "invoices-to-billing-address",
  "weekly-digest-ok",
] as const;

const CLIENT_TERMS = [
  { paymentDays: 14, rateCurrency: "EUR", rateValue: 85, notes: "Net 14 after delivery" },
  { paymentDays: 30, rateCurrency: "EUR", rateValue: 95, notes: "Standard retainer terms" },
  { paymentDays: 7, rateCurrency: "USD", rateValue: 120, notes: "Fast pay, higher rate" },
  { paymentDays: null, rateCurrency: null, rateValue: null, notes: null },
] as const;

const DESK_PROJECTS = [
  { name: "Website relaunch — Northwind", goal: "Ship a 6-page marketing site with CMS handover" },
  { name: "Data pipeline v2 — Halcyon", goal: "Cut ingestion latency below 10 minutes end-to-end" },
  { name: "Quarterly retainer — Brightpath", goal: "Keep the analytics stack healthy, 8h/week cap" },
  { name: "Pricing model rebuild — Fjord", goal: "Rebuild unit economics with verified totals" },
  { name: "Content ops — Quill & Co", goal: "Two newsletters a month, templates in place" },
] as const;

const PROJECT_STATUSES = ["planning", "active", "blocked", "review", "done", "archived"] as const;

const MILESTONE_LABELS = ["Design sign-off", "Staging handover", "CMS migration", "Go-live checklist"] as const;

const PROJECT_RISKS = [
  "Key contact traveling week of Jan 18",
  "Upstream API rate-limited during business hours",
  "Legacy data has known duplicates in Q3 exports",
] as const;

const DOC_KIND_TITLES = [
  { kind: "proposal", title: "Q1 proposal — Halcyon Labs" },
  { kind: "report", title: "Pipeline latency report — week 2" },
  { kind: "contract_draft", title: "Retainer contract — Brightpath" },
  { kind: "memo", title: "Handover memo — Fjord pricing model" },
  { kind: "sow", title: "Statement of work — website relaunch" },
] as const;

const DOC_STATUSES = ["draft", "in_review", "delivered"] as const;

const VERSION_LABELS = ["v1 — first draft", "v2 — tightened", "v3 — pricing aligned"] as const;

const CHANGE_NOTES = [
  "Cut the options section",
  "Aligned rates with retainer terms",
  "Added the verification appendix",
  null,
] as const;

const SPREADSHEET_MODELS = [
  {
    title: "Halcyon — rate model 2027",
    rows: [
      ["Item", "Qty", "Price", "Total"],
      ["Design day", "2", "800", "1600"],
      ["Engineering hour", "18", "95", "1710"],
    ],
    total: "3310",
  },
  {
    title: "Brightpath — retainer hours",
    rows: [
      ["Week", "Planned", "Actual"],
      ["W01", "8", "8.5"],
      ["W02", "8", "7"],
    ],
    total: "15.5",
  },
] as const;

const SHEET_NAMES = ["Rates", "Hours", "Summary"] as const;

const CODE_RUNS = [
  {
    language: "ts" as const,
    code: "const fib = (n: number): number => (n <= 1 ? n : fib(n - 1) + fib(n - 2));\nconsole.log(fib(18));",
    stdout: "2584\n",
  },
  {
    language: "js" as const,
    code: 'const names = ["ada", "linus"];\nconsole.log(names.join(", ").toUpperCase());',
    stdout: "ADA, LINUS\n",
  },
  {
    language: "python" as const,
    code: "import calendar\nprint(calendar.month_name[1].upper())",
    stdout: "JANUARY\n",
  },
  {
    language: "shell" as const,
    code: "ls -1 docs | head -3",
    stdout: "brief.md\nrules.md\nsummary.md\n",
  },
] as const;

const RESEARCH_TOPICS = [
  "EU AI Act — what an SMB SaaS must track in 2027",
  "Postgres 18 upgrade risks for small fleets",
  "Market rates for freelance data engineering, EU",
] as const;

const RESEARCH_SECTIONS = [
  { heading: "What the rules say", text: "Obligations phase in by system type; most SMB duties land in 2027." },
  { heading: "What changes for the stack", text: "Logging and transparency duties touch ingestion and support tooling." },
  { heading: "Open questions", text: "Whether internal tools count as limited-risk systems is still contested." },
] as const;

const RESEARCH_SOURCES = [
  { title: "EU AI Act — official journal summary", url: "https://eur-lex.europa.eu/ai-act-summary", kind: "web" },
  { title: "Compliance notes for SMB providers", url: "https://example.org/smb-ai-act-notes", kind: "doc" },
  { title: "Oversight burdens in deployed ML systems", url: "https://arxiv.org/abs/2027.01234", kind: "paper" },
] as const;

const RESEARCH_CLAIMS = [
  { text: "Transparency duties apply from Aug 2026 for general-purpose systems", verified: true, confidence: 0.9 },
  { text: "Penalties scale with company headcount, not revenue", verified: false, confidence: 0.45 },
  { text: "Most SMB duties land in 2027", verified: true, confidence: 0.72 },
] as const;

const INVOICE_LINE_POOL = [
  { label: "Design sprint facilitation", qty: 2, unit: "day", price: 800 },
  { label: "Pipeline engineering", qty: 18, unit: "hour", price: 95 },
  { label: "Analytics audit", qty: 6, unit: "hour", price: 110 },
  { label: "Newsletter production", qty: 2, unit: "piece", price: 450 },
] as const;

const INVOICE_STATUSES = ["draft", "awaiting_user", "sent", "paid", "overdue"] as const;

const EMAIL_SUBJECTS = [
  "Feedback on v2 deck — Northwind",
  "Re: pipeline latency question",
  "Contract redlines from Brightpath legal",
  "Kickoff scheduling — Fjord analytics",
] as const;

const EMAIL_PARTICIPANTS = [
  "ava@northwind.studio",
  "ines@halcyonlabs.io",
  "tomas@brightpath.co",
  "kari@fjordanalytics.no",
] as const;

const EMAIL_SNIPPETS = [
  "Slide 12 — can we drop the cohort chart?",
  "Numbers in the appendix don't match the sheet.",
  "Friday works for the kickoff call.",
  "Attached the redlined sections.",
] as const;

const EMAIL_CATEGORIES = ["needs_reply", "fyi", "action_item", "client_update", "other"] as const;

const MEETING_TITLES = [
  "Kickoff — pipeline v2",
  "Weekly check-in — Brightpath",
  "Pricing workshop — Fjord",
  "Retainer review — Quill & Co",
] as const;

const MEETING_AGENDAS: string[][] = [
  ["Review latency dashboard", "Agree on rollout order", "Assign migration owners"],
  ["Sprint recap", "Blockers", "Next week's cap"],
];

const ACTION_ITEM_LABELS = [
  "Share staging access",
  "Draft the rollout plan",
  "Confirm the contract redlines",
  "Send updated totals sheet",
] as const;

const ACTION_ITEM_OWNERS = ["user", "agent", "client"] as const;

const DEADLINES = [
  { label: "Send Q1 invoices", severity: "warn" as const, dueIn: 9 },
  { label: "Client renewal decision — Halcyon", severity: "critical" as const, dueIn: 30 },
  { label: "Website go-live freeze — Northwind", severity: "critical" as const, dueIn: 21 },
  { label: "Quarterly report to Brightpath", severity: "info" as const, dueIn: 45 },
] as const;

const TEMPLATE_KIND_TITLES = [
  { kind: "document", title: "Proposal skeleton — 6 sections" },
  { kind: "playbook", title: "Weekly client digest" },
  { kind: "checklist", title: "Pre-delivery verification checklist" },
  { kind: "email", title: "Late invoice nudge (polite)" },
] as const;

const TEMPLATE_STEP_LABELS = [
  "Pull the project board",
  "Draft a 5-line digest",
  "Cross-check every number",
  "Confirm recipient before sending",
  "Log the send in the task board",
] as const;

/* ---------------------------------------------------------------- */
/* DESK — builders                                                    */
/* ---------------------------------------------------------------- */

/** Deterministic realistic `Client` (Northwind Studios → Halcyon Labs → …). */
export function deskFixtureClient(opts: FixtureOpts = {}): Client {
  const { seq, rng, now, userId } = ctxOf(opts, "client");
  const base = rotate(seq, DESK_CLIENTS);
  const terms = rotate(seq, CLIENT_TERMS);
  const id = newId.clientId();
  const client: Client = {
    id,
    userId,
    space: "desk",
    name: base.name,
    contact: {
      name: base.contact,
      email: base.email,
      phone: chance(rng, 0.6) ? "+43 1 555 " + String(pickInt(rng, 1000, 9999)) : null,
    },
    timezone: base.tz,
    status: rotate(seq, CLIENT_STATUSES),
    terms: {
      paymentDays: terms.paymentDays,
      rateCurrency: terms.rateCurrency,
      rateValue: terms.rateValue,
      notes: terms.notes,
    },
    preferences: pickSome(rng, CLIENT_PREFERENCES, pickInt(rng, 1, 2)),
    compartment: id,
    notesEnc: envelope(rng, "client-notes"),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zClient, client);
}

/** Deterministic realistic `Project` with timeline, milestones and risks. */
export function deskFixtureProject(opts: FixtureOpts = {}): Project {
  const { seq, rng, now, userId } = ctxOf(opts, "project");
  const base = rotate(seq, DESK_PROJECTS);
  const project: Project = {
    id: newId.projectId(),
    userId,
    space: "desk",
    clientId: chance(rng, 0.85) ? newId.clientId() : null,
    name: base.name,
    goal: base.goal,
    status: rotate(seq, PROJECT_STATUSES),
    timeline: {
      start: isoPlusDays(now, -pickInt(rng, 10, 60)),
      end: chance(rng, 0.7) ? isoPlusDays(now, pickInt(rng, 30, 120)) : null,
      milestones: [
        { label: rotate(seq, MILESTONE_LABELS), dueAt: isoPlusDays(now, 14), doneAt: null },
        { label: pick(rng, MILESTONE_LABELS), dueAt: isoPlusDays(now, 35), doneAt: chance(rng, 0.25) ? isoPlusDays(now, -3) : null },
      ],
    },
    riskNotes: pickSome(rng, PROJECT_RISKS, pickInt(rng, 0, 2)),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zProject, project);
}

/** Deterministic realistic `Document` with an append-only version history. */
export function deskFixtureDocument(opts: FixtureOpts = {}): Document {
  const { seq, rng, now, userId } = ctxOf(opts, "document");
  const base = rotate(seq, DOC_KIND_TITLES);
  const document: Document = {
    id: newId.documentId(),
    userId,
    space: "desk",
    projectId: chance(rng, 0.6) ? newId.projectId() : null,
    clientId: chance(rng, 0.6) ? newId.clientId() : null,
    kind: base.kind,
    title: base.title,
    currentEnc: envelope(rng, "document-current"),
    versions: [
      { label: rotate(seq, VERSION_LABELS), at: isoPlusDays(now, -2), textEnc: envelope(rng, "doc-v1"), changeNote: pick(rng, CHANGE_NOTES) },
      { label: "v2 — tightened", at: isoPlusDays(now, -1), textEnc: envelope(rng, "doc-v2"), changeNote: pick(rng, CHANGE_NOTES) },
    ],
    status: rotate(seq, DOC_STATUSES),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zDocument, document);
}

/** Deterministic realistic `Spreadsheet` whose totals and checks agree. */
export function deskFixtureSpreadsheet(opts: FixtureOpts = {}): Spreadsheet {
  const { seq, rng, now, userId } = ctxOf(opts, "spreadsheet");
  const model = rotate(seq, SPREADSHEET_MODELS);
  const formulas =
    model.rows[0].length >= 4
      ? [
          { cell: "D2", formula: "=B2*C2", value: model.rows[1][3] ?? "0" },
          { cell: "D3", formula: "=B3*C3", value: model.rows[2][3] ?? "0" },
        ]
      : [{ cell: "C2", formula: "=SUM(B2:B3)", value: model.total }];
  const checksOk = chance(rng, 0.75);
  const sheet: Spreadsheet = {
    id: newId.sheetId(),
    userId,
    space: "desk",
    title: model.title,
    sheets: [{ name: rotate(seq, SHEET_NAMES), rows: model.rows.map((row) => [...row]), formulas }],
    checks: [
      { label: "Grand total equals line sums", expected: model.total, actual: checksOk ? model.total : model.total + "9", ok: checksOk },
    ],
    totalsOk: checksOk,
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zSpreadsheet, sheet);
}

/** Deterministic realistic `CodeRun` across all four languages. */
export function deskFixtureCodeRun(opts: FixtureOpts = {}): CodeRun {
  const { seq, rng, now, userId } = ctxOf(opts, "codeRun");
  const base = rotate(seq, CODE_RUNS);
  const failed = chance(rng, 0.25);
  const run: CodeRun = {
    id: newId.codeRunId(),
    userId,
    space: "desk",
    projectId: chance(rng, 0.7) ? newId.projectId() : null,
    language: base.language,
    code: base.code,
    result: failed
      ? {
          stdout: null,
          stderr: "Error: module 'utils' not found",
          exitCode: 1,
          durationMs: pickInt(rng, 30, 400),
          sandbox: "sim",
        }
      : {
          stdout: base.stdout,
          stderr: null,
          exitCode: 0,
          durationMs: pickInt(rng, 20, 400),
          sandbox: pick(rng, ["microvm", "sim"]),
        },
    status: failed ? "failed" : "done",
    at: now,
    createdAt: now,
  };
  return parseWith(zCodeRun, run);
}

/** Deterministic realistic `ResearchReport` with sources and verified claims. */
export function deskFixtureResearchReport(opts: FixtureOpts = {}): ResearchReport {
  const { seq, rng, now, userId } = ctxOf(opts, "research");
  const report: ResearchReport = {
    id: newId.researchId(),
    userId,
    space: "desk",
    topic: rotate(seq, RESEARCH_TOPICS),
    sections: pickSome(rng, RESEARCH_SECTIONS, pickInt(rng, 2, 3)),
    sources: pickSome(rng, RESEARCH_SOURCES, pickInt(rng, 2, 3)).map((s) => ({
      title: s.title,
      url: s.url,
      accessedAt: isoPlusDays(now, -1),
      kind: s.kind,
    })),
    claims: pickSome(rng, RESEARCH_CLAIMS, pickInt(rng, 2, 3)),
    unverifiedFlags: chance(rng, 0.6) ? ["claim-2-needs-primary-source"] : [],
    createdAt: now,
  };
  return parseWith(zResearchReport, report);
}

/** Deterministic realistic `Invoice` whose total equals the sum of its lines. */
export function deskFixtureInvoice(opts: FixtureOpts = {}): Invoice {
  const { seq, rng, now, userId } = ctxOf(opts, "invoice");
  const lines = pickSome(rng, INVOICE_LINE_POOL, pickInt(rng, 1, 3));
  const year = now.slice(0, 4);
  const status = rotate(seq, INVOICE_STATUSES);
  const issuedAt = isoPlusDays(now, -pickInt(rng, 5, 40));
  const invoice: Invoice = {
    id: newId.invoiceId(),
    userId,
    space: "desk",
    clientId: newId.clientId(),
    number: `INV-${year}-${String(seq).padStart(3, "0")}`,
    lines: lines.map((l) => ({ label: l.label, qty: l.qty, unit: l.unit, unitPrice: { currency: "EUR", value: l.price } })),
    total: { currency: "EUR", value: round2(lines.reduce((sum, l) => sum + l.qty * l.price, 0)) },
    issuedAt,
    dueAt: isoPlusDays(issuedAt, 14),
    status,
    paidAt: status === "paid" ? isoPlusDays(now, -3) : null,
    remindersSent: status === "overdue" ? pickInt(rng, 1, 2) : 0,
    createdAt: now,
  };
  return parseWith(zInvoice, invoice);
}

/** Deterministic realistic `EmailThread` with triage and a sealed draft reply. */
export function deskFixtureEmailThread(opts: FixtureOpts = {}): EmailThread {
  const { seq, rng, now, userId } = ctxOf(opts, "emailThread");
  const clientEmail = rotate(seq, EMAIL_PARTICIPANTS);
  const firstAt = isoPlusDays(now, -3);
  const secondAt = isoPlusDays(now, -2);
  const thread: EmailThread = {
    id: newId.emailThreadId(),
    userId,
    space: "desk",
    clientId: chance(rng, 0.8) ? newId.clientId() : null,
    subject: rotate(seq, EMAIL_SUBJECTS),
    participants: [clientEmail, "me@work.example"],
    messages: [
      {
        from: clientEmail,
        at: firstAt,
        previewEnc: envelope(rng, "email-1"),
        snippet: rotate(seq, EMAIL_SNIPPETS),
        category: rotate(seq, EMAIL_CATEGORIES),
        followUp: chance(rng, 0.5),
      },
      {
        from: "me@work.example",
        at: secondAt,
        previewEnc: envelope(rng, "email-2"),
        snippet: null,
        category: "other",
        followUp: null,
      },
    ],
    lastAt: secondAt,
    triage: {
      priority: pick(rng, ["high", "normal", "low"]),
      draftReplyEnc: chance(rng, 0.5) ? envelope(rng, "draft-reply") : null,
    },
    createdAt: now,
  };
  return parseWith(zEmailThread, thread);
}

/** Deterministic realistic `Meeting` with consent state and action items. */
export function deskFixtureMeeting(opts: FixtureOpts = {}): Meeting {
  const { seq, rng, now, userId } = ctxOf(opts, "meeting");
  const recording = chance(rng, 0.5);
  const meeting: Meeting = {
    id: newId.meetingId(),
    userId,
    space: "desk",
    title: rotate(seq, MEETING_TITLES),
    clientId: chance(rng, 0.8) ? newId.clientId() : null,
    at: isoPlusDays(now, 1),
    durationMin: pick(rng, [30, 45, 60, 90]),
    agenda: rotate(seq, MEETING_AGENDAS),
    prepNotesEnc: envelope(rng, "meeting-prep"),
    consent: { recording, obtained: recording },
    summaryEnc: chance(rng, 0.6) ? envelope(rng, "meeting-summary") : null,
    actionItems: [
      { label: rotate(seq, ACTION_ITEM_LABELS), owner: rotate(seq, ACTION_ITEM_OWNERS), doneAt: null },
      { label: pick(rng, ACTION_ITEM_LABELS), owner: pick(rng, ACTION_ITEM_OWNERS), doneAt: chance(rng, 0.3) ? isoPlusDays(now, -1) : null },
    ],
    createdAt: now,
  };
  return parseWith(zMeeting, meeting);
}

/** Deterministic realistic `Deadline` with dependency edges. */
export function deskFixtureDeadline(opts: FixtureOpts = {}): Deadline {
  const { seq, rng, now, userId } = ctxOf(opts, "deadline");
  const base = rotate(seq, DEADLINES);
  const deadline: Deadline = {
    id: newId.deadlineId(),
    userId,
    space: "desk",
    projectId: chance(rng, 0.7) ? newId.projectId() : null,
    label: base.label,
    dueAt: isoPlusDays(now, base.dueIn),
    severity: base.severity,
    dependsOn: chance(rng, 0.4) ? [newId.deadlineId()] : [],
    createdAt: now,
  };
  return parseWith(zDeadline, deadline);
}

/** Deterministic realistic `Template` (playbooks, checklists, email skeletons). */
export function deskFixtureTemplate(opts: FixtureOpts = {}): Template {
  const { seq, rng, now, userId } = ctxOf(opts, "template");
  const base = rotate(seq, TEMPLATE_KIND_TITLES);
  const steps = pickSome(rng, TEMPLATE_STEP_LABELS, pickInt(rng, 2, 4)).map((label) => ({
    label,
    detailEnc: chance(rng, 0.6) ? envelope(rng, "template-step") : null,
  }));
  const template: Template = {
    id: newId.templateId(),
    userId,
    space: "desk",
    kind: base.kind,
    title: base.title,
    steps,
    usageCount: pickInt(rng, 0, 40),
    lastUsedAt: chance(rng, 0.7) ? isoPlusDays(now, -6) : null,
    createdAt: now,
  };
  return parseWith(zTemplate, template);
}

/* ---------------------------------------------------------------- */
/* Platform entities (both spaces) — builders                         */
/* ---------------------------------------------------------------- */

/** Deterministic realistic `OsUser`. */
export function fixtureOsUser(opts: FixtureOpts = {}): OsUser {
  const { rng, now } = ctxOf(opts, "osUser");
  const user: OsUser = {
    id: newId.userId(),
    createdAt: now,
    timezone: pick(rng, ["Europe/Vienna", "Europe/Lisbon", "America/New_York"]),
    locale: pick(rng, ["en-AT", "en-GB", "de-AT"]),
    displayName: pick(rng, ["Jordan", "Sam", "Alex"]),
  };
  return parseWith(zOsUser, user);
}

/** Deterministic realistic `Conversation` (default space: home). */
export function fixtureConversation(opts: FixtureOpts = {}): Conversation {
  const { rng, now, userId, space } = ctxOf(opts, "conversation");
  const conversation: Conversation = {
    id: newId.conversationId(),
    userId,
    space,
    title: pick(rng, ["Weekend planning", "Trip notes", "Receipt question", "Evening wind-down"]),
    mode: pick(rng, ["chat", "off_record"]),
    createdAt: now,
    updatedAt: now,
    lastMessagePreview: chance(rng, 0.8) ? "…" : null,
  };
  return parseWith(zConversation, conversation);
}

/** Deterministic realistic `Message` (assistant turns carry tool traces). */
export function fixtureMessage(opts: FixtureOpts = {}): Message {
  const { rng, now } = ctxOf(opts, "message");
  const role = pick(rng, ["user", "assistant", "system"] as const);
  const message: Message = {
    id: newId.messageId(),
    conversationId: newId.conversationId(),
    role,
    contentEnc: envelope(rng, "message"),
    createdAt: now,
    toolTrace:
      role === "assistant"
        ? [
            {
              tool: pick(rng, ["journal_entry_write", "memory_write", "bill_list", "invoice_draft"]),
              at: now,
              status: pick(rng, ["executed", "awaiting_approval", "failed", "refused"]),
              summaryBlind: "tool call completed (content-free summary)",
              latencyMs: pickInt(rng, 40, 2500),
            },
          ]
        : undefined,
    modelTag: role === "assistant" ? pick(rng, ["reasoner-large", "responder-fast"]) : undefined,
  };
  return parseWith(zMessage, message);
}

/** Deterministic realistic `MemoryRecord` (both spaces via `opts.space`). */
export function fixtureMemoryRecord(opts: FixtureOpts = {}): MemoryRecord {
  const { rng, now, userId, space } = ctxOf(opts, "memory");
  const memory: MemoryRecord = {
    id: newId.memoryId(),
    userId,
    space,
    type: pick(rng, ["people", "life_fact", "preference", "client", "project", "technical"]),
    contentEnc: envelope(rng, "memory"),
    summary: pick(rng, [
      "Prefers being asked before bookings are finalized",
      "Runs three mornings a week",
      "Wants invoices drafted, never sent",
      "Keeps Monday mornings meeting-free",
    ]),
    embeddingEnc: envelope(rng, "embedding"),
    sourceKind: pick(rng, ["user", "agent_inferred", "file", "connector"]),
    sourceRef: chance(rng, 0.5) ? newId.messageId() : null,
    sensitivity: pick(rng, ["normal", "sensitive"]),
    confidence: round2(0.55 + rng() * 0.4),
    expiresAt: chance(rng, 0.3) ? isoPlusDays(now, 30) : null,
    compartment: space === "desk" && chance(rng, 0.6) ? newId.clientId() : null,
    pinned: chance(rng, 0.2),
    createdAt: now,
    updatedAt: now,
    deletedAt: chance(rng, 0.1) ? isoPlusDays(now, 1) : null,
  };
  return parseWith(zMemoryRecord, memory);
}

/** Deterministic realistic `MemoryWriteProposal` (agent-inferred style). */
export function fixtureMemoryWriteProposal(opts: FixtureOpts = {}): MemoryWriteProposal {
  const { rng, space } = ctxOf(opts, "memoryProposal");
  const proposal: MemoryWriteProposal = {
    type: pick(rng, ["life_fact", "preference", "client", "method"]),
    content: pick(rng, [
      "Books low-floor seats when available",
      "Prefers brief weekly digests over live pings",
      "Works in 90-minute blocks before lunch",
    ]),
    sourceKind: "agent_inferred",
    sourceRef: null,
    sensitivity: "normal",
    confidence: 0.6,
    compartment: space === "desk" ? newId.clientId() : null,
  };
  return parseWith(zMemoryWriteProposal, proposal);
}

/** Deterministic realistic `FileRecord`. */
export function fixtureFileRecord(opts: FixtureOpts = {}): FileRecord {
  const { rng, now, userId, space } = ctxOf(opts, "file");
  const file: FileRecord = {
    id: newId.fileId(),
    userId,
    space,
    path: pick(rng, ["vault/2027/passport.pdf", "vault/2027/lipid-panel.pdf", "vault/2027/brand-kit.zip"]),
    mime: pick(rng, ["application/pdf", "image/jpeg", "application/zip"]),
    bytesEnc: envelope(rng, "file-bytes"),
    sizeBytes: pickInt(rng, 2_000, 5_000_000),
    keyRef: `key_${hex(rng, 8)}`,
    sourceKind: pick(rng, ["upload", "agent", "connector", "vault"]),
    expiresAt: chance(rng, 0.3) ? isoPlusDays(now, 30) : null,
    createdAt: now,
  };
  return parseWith(zFileRecord, file);
}

/** Deterministic realistic `Connection` (google, slack, bank…). */
export function fixtureConnection(opts: FixtureOpts = {}): Connection {
  const { rng, now, userId, space } = ctxOf(opts, "connection");
  const status = pick(rng, ["connected", "connected", "disconnected", "expired"] as const);
  const connection: Connection = {
    id: newId.connectionId(),
    userId,
    space,
    provider: pick(rng, ["google", "microsoft", "slack", "github", "notion", "travel", "bank", "mail"]),
    tokenRef: `vlt_${hex(rng, 8)}`,
    scopes: pickSome(rng, ["calendar.readonly", "mail.read", "files.read", "bank.accounts.readonly"], pickInt(rng, 1, 3)),
    status,
    connectedAt: isoPlusDays(now, -90),
    disconnectedAt: status !== "connected" ? isoPlusDays(now, -10) : null,
  };
  return parseWith(zConnection, connection);
}

/** Deterministic realistic `TaskRecord` (a bounded agent loop run). */
export function fixtureTaskRecord(opts: FixtureOpts = {}): TaskRecord {
  const { rng, now, userId, space } = ctxOf(opts, "task");
  const status = pick(rng, ["queued", "running", "awaiting_approval", "done", "failed", "stopped"] as const);
  const task: TaskRecord = {
    id: newId.taskId(),
    userId,
    space,
    goal: pick(rng, ["Draft the weekly client digest", "Plan the Kyoto trip window", "Reconcile the Brightpath invoice"]),
    status,
    steps: pickInt(rng, 0, 18),
    budgetLimitUnits: 200,
    spentUnits: pickInt(rng, 0, 120),
    startedAt: status === "queued" ? null : isoPlusDays(now, -1),
    finishedAt: status === "done" || status === "failed" || status === "stopped" ? now : null,
    lastErrorBlind: status === "failed" ? "step failed (content-free)" : null,
    checkpointRef: chance(rng, 0.4) ? newId.checkpointId() : null,
    createdAt: now,
  };
  return parseWith(zTaskRecord, task);
}

/** Deterministic realistic `ApprovalRecord` bound to a sha-256 args hash. */
export function fixtureApprovalRecord(opts: FixtureOpts = {}): ApprovalRecord {
  const { seq, rng, now, userId, space } = ctxOf(opts, "approval");
  const tool = pick(rng, ["invoice_send", "trip_booking", "memory_write"]);
  const status = pick(rng, ["pending", "approved", "rejected", "expired"] as const);
  const approval: ApprovalRecord = {
    id: newId.approvalId(),
    taskId: chance(rng, 0.7) ? newId.taskId() : null,
    userId,
    space,
    tool,
    argsHash: sha256Hex(`fixture:${tool}:${seq}`),
    previewJson: JSON.stringify({
      headline: "Send invoice INV-2027-004 to Northwind Studios",
      recipient: "billing@northwind.studio",
      amountOrCount: "EUR 1710.00",
      reversible: false,
      dataDestination: "smtp",
    }),
    status,
    expiresAt: isoPlusDays(now, 1),
    decidedAt: status === "approved" || status === "rejected" ? now : null,
    decidedBy: status === "approved" || status === "rejected" ? userId : null,
    createdAt: now,
  };
  return parseWith(zApprovalRecord, approval);
}

/** Deterministic realistic `CheckpointRecord` (sealed loop state). */
export function fixtureCheckpointRecord(opts: FixtureOpts = {}): CheckpointRecord {
  const { rng, now, space } = ctxOf(opts, "checkpoint");
  const checkpoint: CheckpointRecord = {
    id: newId.checkpointId(),
    taskId: newId.taskId(),
    space,
    stateEnc: envelope(rng, "checkpoint-state"),
    stepIndex: pickInt(rng, 0, 12),
    createdAt: now,
  };
  return parseWith(zCheckpointRecord, checkpoint);
}

/** Deterministic realistic `ScheduleRecord` (cron + standing instruction). */
export function fixtureScheduleRecord(opts: FixtureOpts = {}): ScheduleRecord {
  const { seq, rng, now, userId, space } = ctxOf(opts, "schedule");
  const schedule: ScheduleRecord = {
    id: newId.scheduleId(),
    userId,
    space,
    cron: rotate(seq, ["30 9 * * 1", "0 8 * * *", "15 18 * * 5", "0 9 1 * *"]),
    instruction: pick(rng, ["Draft the weekly client digest", "Scan bills and flag due in 7 days", "Summarize the weekend journal entries"]),
    enabled: chance(rng, 0.8),
    lastRunAt: isoPlusDays(now, -7),
    nextRunAt: isoPlusDays(now, 1),
    createdAt: now,
  };
  return parseWith(zScheduleRecord, schedule);
}

/** Deterministic realistic `AuditEntry` — content-blind by construction. */
export function fixtureAuditEntry(opts: FixtureOpts = {}): AuditEntry {
  const { rng, now, userId, space } = ctxOf(opts, "audit");
  const audit: AuditEntry = {
    id: newId.auditId(),
    userId,
    space,
    actor: pick(rng, ["user", "agent", "bridge", "system"]),
    action: pick(rng, ["tool_call", "memory_write", "connection_connect", "export_request", "approval_decide"]),
    objectRef: newId.memoryId(),
    result: pick(rng, ["ok", "ok", "ok", "refused", "error"]),
    createdAt: now,
  };
  return parseWith(zAuditEntry, audit);
}

/** Deterministic realistic `NotificationRecord` with a blind lock-screen title. */
export function fixtureNotificationRecord(opts: FixtureOpts = {}): NotificationRecord {
  const { rng, now, userId, space } = ctxOf(opts, "notification");
  const notification: NotificationRecord = {
    id: newId.notificationId(),
    userId,
    space,
    kind: pick(rng, ["approval", "reminder", "deadline", "bill", "trip", "reply", "system"]),
    titleBlind: space === "home" ? "1 private item" : "1 work item",
    bodyEnc: envelope(rng, "notification-body"),
    readAt: chance(rng, 0.3) ? isoPlusDays(now, -1) : null,
    createdAt: now,
  };
  return parseWith(zNotificationRecord, notification);
}
