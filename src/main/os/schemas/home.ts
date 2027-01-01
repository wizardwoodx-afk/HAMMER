/**
 * SelfImpulse OS — schemas/home
 *
 * The HOME domain model: the private life engine's entities — people you
 * love, journal entries, trips, health, bills, the vault, reminders, goals
 * and moments. Every row is space-stamped `'home'` (the storage layer refuses
 * unstamped or mismatched rows), every field holding real content is a
 * sealed `…Enc` envelope (never plaintext), and every field a lock screen or
 * audit row might see has a content-blind twin (`labelBlind`).
 *
 * Interfaces are hand-declared (single source of truth for other modules),
 * zod schemas validate them exactly, and `SchemaMatches` guards prove the
 * two stay in lock-step at compile time.
 */

import { z } from "zod";

import type { Space } from "@/main/os/kernel/space";
import { zContentEnc, zCurrency, zDateDay, zId, zIso, zTime, type SchemaMatches } from "./zod";

/* ---------------------------------------------------------------- */
/* Shared value types                                                */
/* ---------------------------------------------------------------- */

/**
 * Money with a possibly-unknown amount — trip budgets and option estimates
 * while the plan is still being shaped (`amount: null` = not priced yet).
 */
export interface MoneyAmount {
  currency: string;
  amount: number | null;
}

/** Money with a settled amount — paid/booked prices. */
export interface Price {
  currency: string;
  amount: number;
}

/** A dated fact about a person ("anniversary", "moved to Lisbon"). */
export interface ImportantDate {
  label: string;
  date: string;
}

/* ---------------------------------------------------------------- */
/* Person                                                            */
/* ---------------------------------------------------------------- */

/** Person kinds — the closeness tiers Home reasoning uses. */
export type PersonKind = "family" | "partner" | "friend" | "colleague_personal";

/** A person in the private graph — never a Desk contact. */
export interface Person {
  id: string;
  userId: string;
  space: "home";
  kind: PersonKind;
  name: string;
  /** `YYYY-MM-DD` or null when unknown. */
  birthday: string | null;
  /** Sealed free-form notes about the person. */
  notesEnc: string;
  importantDates: ImportantDate[];
  giftIdeas: string[];
  /** Hard wall: the agent never surfaces these topics unprompted. */
  doNotBringUp: boolean;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

const PERSON_KIND_VALUES = ["family", "partner", "friend", "colleague_personal"] as const satisfies readonly PersonKind[];
/** Validates `PersonKind`. */
export const zPersonKind = z.enum(PERSON_KIND_VALUES);

/** Validates `MoneyAmount`. */
export const zMoneyAmount = z.object({
  currency: zCurrency,
  amount: z.number().min(0).nullable(),
});

/** Validates `Price`. */
export const zPrice = z.object({
  currency: zCurrency,
  amount: z.number().min(0),
});

/** Validates `ImportantDate`. */
export const zImportantDate = z.object({
  label: z.string().min(1),
  date: zDateDay,
});

/** Validates `Person`. */
export const zPerson = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  kind: zPersonKind,
  name: z.string().min(1),
  birthday: zDateDay.nullable(),
  notesEnc: zContentEnc,
  importantDates: z.array(zImportantDate),
  giftIdeas: z.array(z.string().min(1)),
  doNotBringUp: z.boolean(),
  tags: z.array(z.string().min(1)),
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Journal                                                           */
/* ---------------------------------------------------------------- */

/** Journal mood — nullable on days the user just logs text. */
export type JournalMood = "low" | "flat" | "ok" | "good" | "great";

/** One journal entry — always sealed, never shown outside the Home space. */
export interface JournalEntry {
  id: string;
  userId: string;
  space: "home";
  mood: JournalMood | null;
  /** 1..5 or null. */
  energy: number | null;
  /** Sealed entry body. */
  textEnc: string;
  title: string | null;
  createdAt: string;
  tags: string[];
}

const JOURNAL_MOOD_VALUES = ["low", "flat", "ok", "good", "great"] as const satisfies readonly JournalMood[];
/** Validates `JournalMood`. */
export const zJournalMood = z.enum(JOURNAL_MOOD_VALUES);

/** Validates `JournalEntry`. */
export const zJournalEntry = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  mood: zJournalMood.nullable(),
  energy: z.number().int().min(1).max(5).nullable(),
  textEnc: zContentEnc,
  title: z.string().min(1).nullable(),
  createdAt: zIso,
  tags: z.array(z.string().min(1)),
});

/* ---------------------------------------------------------------- */
/* Trip                                                              */
/* ---------------------------------------------------------------- */

/** Trip lifecycle. */
export type TripStatus = "idea" | "planning" | "booked" | "done" | "archived";

/** A candidate option while a trip is still an idea/being planned. */
export interface TripOption {
  label: string;
  estimate: MoneyAmount;
  pros: string[];
  cons: string[];
  /** Routes with dawn departures get filtered out when true. */
  flightAvoidsEarly: boolean;
}

/** A scheduled item inside one trip day. */
export interface TripDayItem {
  /** `HH:MM` or null for "someday today". */
  time: string | null;
  label: string;
  confirmed: boolean;
}

/** One day of the itinerary. */
export interface TripDay {
  /** `YYYY-MM-DD`. */
  date: string;
  items: TripDayItem[];
}

/** What was actually booked for a trip. */
export type TripBookingKind = "flight" | "hotel" | "train" | "other";

/** Booking lifecycle — `pending_approval` gates the irreversible ones. */
export type TripBookingStatus = "pending_approval" | "booked" | "cancelled";

/** A concrete booking attached to a trip. */
export interface TripBooking {
  /** Confirmation/booking reference (never content-bearing alone). */
  ref: string;
  kind: TripBookingKind;
  status: TripBookingStatus;
  price: Price | null;
  /** Watch this booking for delays/cancellations when true. */
  delayAlerts: boolean;
}

/** A trip Home helps imagine, plan, book and remember. */
export interface Trip {
  id: string;
  userId: string;
  space: "home";
  title: string;
  status: TripStatus;
  /** ISO instants or null while undecided. */
  windowStart: string | null;
  windowEnd: string | null;
  budget: MoneyAmount;
  options: TripOption[];
  itinerary: TripDay[];
  bookings: TripBooking[];
  /** Person ids from the `people` graph travelling along. */
  companions: string[];
  /** Sealed free notes. */
  notesEnc: string;
  createdAt: string;
  updatedAt: string;
}

const TRIP_STATUS_VALUES = ["idea", "planning", "booked", "done", "archived"] as const satisfies readonly TripStatus[];
/** Validates `TripStatus`. */
export const zTripStatus = z.enum(TRIP_STATUS_VALUES);

/** Validates `TripOption`. */
export const zTripOption = z.object({
  label: z.string().min(1),
  estimate: zMoneyAmount,
  pros: z.array(z.string().min(1)),
  cons: z.array(z.string().min(1)),
  flightAvoidsEarly: z.boolean(),
});

/** Validates `TripDayItem`. */
export const zTripDayItem = z.object({
  time: zTime.nullable(),
  label: z.string().min(1),
  confirmed: z.boolean(),
});

/** Validates `TripDay`. */
export const zTripDay = z.object({
  date: zDateDay,
  items: z.array(zTripDayItem),
});

const TRIP_BOOKING_KIND_VALUES = ["flight", "hotel", "train", "other"] as const satisfies readonly TripBookingKind[];
/** Validates `TripBookingKind`. */
export const zTripBookingKind = z.enum(TRIP_BOOKING_KIND_VALUES);

const TRIP_BOOKING_STATUS_VALUES = ["pending_approval", "booked", "cancelled"] as const satisfies readonly TripBookingStatus[];
/** Validates `TripBookingStatus`. */
export const zTripBookingStatus = z.enum(TRIP_BOOKING_STATUS_VALUES);

/** Validates `TripBooking`. */
export const zTripBooking = z.object({
  ref: z.string().min(1),
  kind: zTripBookingKind,
  status: zTripBookingStatus,
  price: zPrice.nullable(),
  delayAlerts: z.boolean(),
});

/** Validates `Trip`. */
export const zTrip = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  title: z.string().min(1),
  status: zTripStatus,
  windowStart: zIso.nullable(),
  windowEnd: zIso.nullable(),
  budget: zMoneyAmount,
  options: z.array(zTripOption),
  itinerary: z.array(zTripDay),
  bookings: z.array(zTripBooking),
  companions: z.array(zId),
  notesEnc: zContentEnc,
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Health                                                            */
/* ---------------------------------------------------------------- */

/** Health artifact kinds the vault + timeline understand. */
export type HealthKind = "lab_report" | "appointment" | "medicine" | "vitals" | "note";

/** A health record — sealed structured payload, surfaced questions/steps. */
export interface HealthRecord {
  id: string;
  userId: string;
  space: "home";
  kind: HealthKind;
  /** ISO instant when the lab/appointment/vitals happened. */
  occurredAt: string;
  title: string;
  /** Sealed structured payload (values, units, ranges). */
  dataEnc: string;
  /** Questions to raise with a doctor next visit. */
  doctorQuestions: string[];
  nextSteps: string[];
  followUpAt: string | null;
  createdAt: string;
}

const HEALTH_KIND_VALUES = ["lab_report", "appointment", "medicine", "vitals", "note"] as const satisfies readonly HealthKind[];
/** Validates `HealthKind`. */
export const zHealthKind = z.enum(HEALTH_KIND_VALUES);

/** Validates `HealthRecord`. */
export const zHealthRecord = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  kind: zHealthKind,
  occurredAt: zIso,
  title: z.string().min(1),
  dataEnc: zContentEnc,
  doctorQuestions: z.array(z.string().min(1)),
  nextSteps: z.array(z.string().min(1)),
  followUpAt: zIso.nullable(),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Bills                                                             */
/* ---------------------------------------------------------------- */

/** Bill lifecycle. */
export type BillStatus = "upcoming" | "paid" | "overdue" | "auto";

/** Payment recurrence — null for one-off bills. */
export type BillRecurrence = "once" | "monthly" | "quarterly" | "yearly";

/** Where the bill row came from. */
export type BillSource = "bank_readonly" | "manual";

/** Money due — `{currency, value}` shape (matches the bills screen). */
export interface BillMoney {
  currency: string;
  value: number;
}

/** A bill Home tracks (never pays without approval). */
export interface Bill {
  id: string;
  userId: string;
  space: "home";
  name: string;
  amount: BillMoney;
  /** ISO instant the bill is due. */
  dueAt: string;
  status: BillStatus;
  recurrence: BillRecurrence | null;
  paidAt: string | null;
  source: BillSource;
  createdAt: string;
}

const BILL_STATUS_VALUES = ["upcoming", "paid", "overdue", "auto"] as const satisfies readonly BillStatus[];
/** Validates `BillStatus`. */
export const zBillStatus = z.enum(BILL_STATUS_VALUES);

const BILL_RECURRENCE_VALUES = ["once", "monthly", "quarterly", "yearly"] as const satisfies readonly BillRecurrence[];
/** Validates `BillRecurrence`. */
export const zBillRecurrence = z.enum(BILL_RECURRENCE_VALUES);

const BILL_SOURCE_VALUES = ["bank_readonly", "manual"] as const satisfies readonly BillSource[];
/** Validates `BillSource`. */
export const zBillSource = z.enum(BILL_SOURCE_VALUES);

/** Validates `BillMoney`. */
export const zBillMoney = z.object({
  currency: zCurrency,
  value: z.number().min(0),
});

/** Validates `Bill`. */
export const zBill = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  name: z.string().min(1),
  amount: zBillMoney,
  dueAt: zIso,
  status: zBillStatus,
  recurrence: zBillRecurrence.nullable(),
  paidAt: zIso.nullable(),
  source: zBillSource,
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Vault                                                             */
/* ---------------------------------------------------------------- */

/** Vault document kinds. */
export type VaultDocKind = "id" | "insurance" | "receipt" | "warranty" | "medical" | "tax" | "legal" | "other";

/** A vault document — metadata here, sealed bytes in `files`. */
export interface VaultDoc {
  id: string;
  userId: string;
  space: "home";
  kind: VaultDocKind;
  title: string;
  expiresAt: string | null;
  /** FileRecord id of the sealed bytes, or null while only metadata exists. */
  fileRef: string | null;
  mime: string | null;
  sizeBytes: number | null;
  tags: string[];
  createdAt: string;
}

const VAULT_DOC_KIND_VALUES = [
  "id",
  "insurance",
  "receipt",
  "warranty",
  "medical",
  "tax",
  "legal",
  "other",
] as const satisfies readonly VaultDocKind[];
/** Validates `VaultDocKind`. */
export const zVaultDocKind = z.enum(VAULT_DOC_KIND_VALUES);

/** Validates `VaultDoc`. */
export const zVaultDoc = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  kind: zVaultDocKind,
  title: z.string().min(1),
  expiresAt: zIso.nullable(),
  fileRef: zId.nullable(),
  mime: z.string().min(1).nullable(),
  sizeBytes: z.number().int().min(0).nullable(),
  tags: z.array(z.string().min(1)),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Reminders                                                         */
/* ---------------------------------------------------------------- */

/** Reminder recurrence — null for one-shot reminders. */
export type ReminderRecurrence = "once" | "daily" | "weekly" | "monthly" | "yearly";

/** A reminder with a content-blind twin for lock-screen surfaces. */
export interface Reminder {
  id: string;
  userId: string;
  space: "home";
  /** Content-blind label — the only text a locked surface may render. */
  labelBlind: string;
  /** Sealed full label, rendered only inside the unlocked Home space. */
  labelEnc: string;
  /** ISO instant. */
  dueAt: string;
  recurrence: ReminderRecurrence | null;
  /** Skip firing inside the user's quiet hours when true. */
  quietHoursRespect: boolean;
  doneAt: string | null;
  createdAt: string;
}

const REMINDER_RECURRENCE_VALUES = ["once", "daily", "weekly", "monthly", "yearly"] as const satisfies readonly ReminderRecurrence[];
/** Validates `ReminderRecurrence`. */
export const zReminderRecurrence = z.enum(REMINDER_RECURRENCE_VALUES);

/** Validates `Reminder`. */
export const zReminder = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  labelBlind: z.string().min(1),
  labelEnc: zContentEnc,
  dueAt: zIso,
  recurrence: zReminderRecurrence.nullable(),
  quietHoursRespect: z.boolean(),
  doneAt: zIso.nullable(),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Goals                                                             */
/* ---------------------------------------------------------------- */

/** Goal check-in contract — `gentle` is hard-wired true (product law: no nagging). */
export interface GoalCheckIn {
  enabled: boolean;
  /** Check-in interval in days. */
  cadenceDays: number;
  gentle: true;
}

/** A progress log entry. */
export interface GoalProgressEntry {
  at: string;
  note: string;
}

/** Goal lifecycle. */
export type GoalStatus = "active" | "paused" | "achieved" | "dropped";

/** A life goal Home supports with gentle, opted-in check-ins. */
export interface Goal {
  id: string;
  userId: string;
  space: "home";
  title: string;
  /** Free-form target description, e.g. "10k under 55:00". */
  target: string | null;
  /** Free-form horizon ("by summer", "by June"). */
  by: string | null;
  checkIn: GoalCheckIn;
  progressLog: GoalProgressEntry[];
  status: GoalStatus;
  createdAt: string;
}

const GOAL_STATUS_VALUES = ["active", "paused", "achieved", "dropped"] as const satisfies readonly GoalStatus[];
/** Validates `GoalStatus`. */
export const zGoalStatus = z.enum(GOAL_STATUS_VALUES);

/** Validates `GoalCheckIn` — `gentle` pinned to `true` by schema. */
export const zGoalCheckIn = z.object({
  enabled: z.boolean(),
  cadenceDays: z.number().int().min(1),
  gentle: z.literal(true),
});

/** Validates `GoalProgressEntry`. */
export const zGoalProgressEntry = z.object({
  at: zIso,
  note: z.string().min(1),
});

/** Validates `Goal`. */
export const zGoal = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  title: z.string().min(1),
  target: z.string().min(1).nullable(),
  by: z.string().min(1).nullable(),
  checkIn: zGoalCheckIn,
  progressLog: z.array(zGoalProgressEntry),
  status: zGoalStatus,
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Moments                                                           */
/* ---------------------------------------------------------------- */

/** Moment kinds — ephemeral captures that may never enter memory. */
export type MomentKind = "vent" | "reflection" | "off_record" | "milestone";

/** A moment — sealed; `off_record` ones are dropped after the reply. */
export interface Moment {
  id: string;
  userId: string;
  space: "home";
  at: string;
  kind: MomentKind;
  textEnc: string;
  offRecord: boolean;
  createdAt: string;
}

const MOMENT_KIND_VALUES = ["vent", "reflection", "off_record", "milestone"] as const satisfies readonly MomentKind[];
/** Validates `MomentKind`. */
export const zMomentKind = z.enum(MOMENT_KIND_VALUES);

/** Validates `Moment`. */
export const zMoment = z.object({
  id: zId,
  userId: zId,
  space: z.literal("home"),
  at: zIso,
  kind: zMomentKind,
  textEnc: zContentEnc,
  offRecord: z.boolean(),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Compile-time guards: zod output ⇄ interface                       */
/* ---------------------------------------------------------------- */

const _guardPerson: SchemaMatches<Person, z.infer<typeof zPerson>> = true;
const _guardJournalEntry: SchemaMatches<JournalEntry, z.infer<typeof zJournalEntry>> = true;
const _guardTrip: SchemaMatches<Trip, z.infer<typeof zTrip>> = true;
const _guardTripOption: SchemaMatches<TripOption, z.infer<typeof zTripOption>> = true;
const _guardTripDay: SchemaMatches<TripDay, z.infer<typeof zTripDay>> = true;
const _guardTripDayItem: SchemaMatches<TripDayItem, z.infer<typeof zTripDayItem>> = true;
const _guardTripBooking: SchemaMatches<TripBooking, z.infer<typeof zTripBooking>> = true;
const _guardHealthRecord: SchemaMatches<HealthRecord, z.infer<typeof zHealthRecord>> = true;
const _guardBill: SchemaMatches<Bill, z.infer<typeof zBill>> = true;
const _guardVaultDoc: SchemaMatches<VaultDoc, z.infer<typeof zVaultDoc>> = true;
const _guardReminder: SchemaMatches<Reminder, z.infer<typeof zReminder>> = true;
const _guardGoal: SchemaMatches<Goal, z.infer<typeof zGoal>> = true;
const _guardGoalCheckIn: SchemaMatches<GoalCheckIn, z.infer<typeof zGoalCheckIn>> = true;
const _guardMoment: SchemaMatches<Moment, z.infer<typeof zMoment>> = true;
const _guardMoneyAmount: SchemaMatches<MoneyAmount, z.infer<typeof zMoneyAmount>> = true;
const _guardPrice: SchemaMatches<Price, z.infer<typeof zPrice>> = true;
const _guardImportantDate: SchemaMatches<ImportantDate, z.infer<typeof zImportantDate>> = true;
const _guardBillMoney: SchemaMatches<BillMoney, z.infer<typeof zBillMoney>> = true;
