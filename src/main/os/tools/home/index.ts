/**
 * SelfImpulse OS — tools/home barrel
 *
 * Every Home-space tool, one name per concern. The mandatory names the sim
 * brain plans verbatim (reminder_create, trip_option_draft,
 * trip_booking_create, health_record_store, money_summary_read,
 * journal_entry_write, people_notes_read) are implemented EXACTLY so, and
 * every name present in HOME_POLICY_SEED exists here with its seed row's
 * level/reversible/externalSideEffect matched verbatim (the test suite
 * asserts the alignment). Names not in the seed get their policy row from
 * HOME_POLICY_SUPPLEMENT below.
 *
 * TABLE MAP — the binding convention this suite defines (SpaceStore.table
 * accepts any string; these are OURS, documented once here):
 *
 *   Home entity tables:
 *     people           Person         — the private people graph
 *     journal          JournalEntry   — sealed journal entries
 *     trips            Trip           — options, itinerary, bookings
 *     health           HealthRecord    — lab reports, appointments, medicines, vitals
 *     bills            Bill           — tracked money due (bank-read-only or manual)
 *     vault            VaultDoc       — vault document metadata (bytes in `files`)
 *     reminders        Reminder       — labelBlind + sealed labelEnc
 *     goals            Goal           — gentle check-in goals with progress logs
 *     moments          Moment         — ephemeral captures (off-record rows drop after the reply)
 *     calendar_events  CalendarEvent  — personal calendar events (local shape, support.ts)
 *
 *   Shared platform tables (same names both spaces, never same database):
 *     conversations, messages, memories, files, connections, tasks,
 *     approvals, checkpoints, schedules, audit, notifications
 *
 * Rows in every table carry the `space: "home"` stamp; the storage wall
 * refuses anything else. Content-bearing fields are sealed `…Enc` envelopes
 * via the Home keyring (support.seal).
 */

import type { ToolDef } from "@/main/os/tools/types";
import type { ToolPolicyTable } from "@/main/os/policy/engine";
import type { ToolPolicyRegistration, ToolPolicyRegistry } from "@/main/os/policy/registry";
import { HOME_POLICY_SEED } from "@/main/os/policy/registry";
import { REMINDER_TOOLS } from "./reminders";
import { JOURNAL_TOOLS } from "./journal";
import { PEOPLE_TOOLS } from "./people";
import { TRIP_TOOLS } from "./trips";
import { HEALTH_TOOLS } from "./health";
import { MONEY_TOOLS } from "./money";
import { VAULT_TOOLS } from "./vault";
import { CALENDAR_TOOLS } from "./calendar";
import { GOAL_TOOLS } from "./goals";
import { BRIEF_TOOLS } from "./brief";
import { MOMENT_TOOLS } from "./moments";
import { CRISIS_TOOLS } from "./crisis";

/** Every Home-space ToolDef, in domain order. */
export const HOME_TOOLS: readonly ToolDef[] = [
  ...REMINDER_TOOLS,
  ...JOURNAL_TOOLS,
  ...PEOPLE_TOOLS,
  ...TRIP_TOOLS,
  ...HEALTH_TOOLS,
  ...MONEY_TOOLS,
  ...VAULT_TOOLS,
  ...CALENDAR_TOOLS,
  ...GOAL_TOOLS,
  ...BRIEF_TOOLS,
  ...MOMENT_TOOLS,
  ...CRISIS_TOOLS,
];

/** Find a Home tool by its exact name; null when absent (default deny). */
export function homeToolByName(name: string): ToolDef | null {
  return HOME_TOOLS.find((tool) => tool.name === name) ?? null;
}

/** The table map as data (see the header comment for the full documentation). */
export const HOME_TABLES: Readonly<Record<string, string>> = {
  people: "Person — the private people graph",
  journal: "JournalEntry — sealed journal entries",
  trips: "Trip — options, itinerary, bookings",
  health: "HealthRecord — lab reports, appointments, medicines, vitals",
  bills: "Bill — tracked money due (bank-read-only or manual)",
  vault: "VaultDoc — vault document metadata (bytes in 'files')",
  reminders: "Reminder — content-blind lock-screen label + sealed labelEnc",
  goals: "Goal — gentle check-in goals with progress logs",
  moments: "Moment — ephemeral captures (off-record rows drop after the reply)",
  calendar_events: "CalendarEvent — personal calendar events (local shape, support.ts)",
  conversations: "shared — chat threads (the off-record mode lives here)",
  messages: "shared — chat turns",
  memories: "shared — memory records",
  files: "shared — sealed file bytes",
  connections: "shared — connector links",
  tasks: "shared — loop task records",
  approvals: "shared — approval records (booking/payment/message gates)",
  checkpoints: "shared — loop checkpoints",
  schedules: "shared — cron standing instructions",
  audit: "shared — content-blind action log",
  notifications: "shared — blind-title notifications",
};

/**
 * Policy rows for tool names NOT already covered by HOME_POLICY_SEED —
 * the curated supplement the Home registry needs to make every tool above
 * runnable. Levels follow the product ladder: reads are free, private
 * writes notify; nothing here is external or irreversible.
 */
export const HOME_POLICY_SUPPLEMENT: ToolPolicyTable = {
  reminder_list: { level: "free", reversible: true, externalSideEffect: false },
  journal_read_recent: { level: "free", reversible: true, externalSideEffect: false },
  people_notes_read: { level: "free", reversible: true, externalSideEffect: false },
  people_notes_write: { level: "notify", reversible: true, externalSideEffect: false },
  person_special_date_add: { level: "notify", reversible: true, externalSideEffect: false },
  person_do_not_bring_up: { level: "notify", reversible: true, externalSideEffect: false },
  trip_itinerary_day_add: { level: "notify", reversible: true, externalSideEffect: false },
  trip_delay_alerts_toggle: { level: "notify", reversible: true, externalSideEffect: false },
  health_record_store: { level: "notify", reversible: true, externalSideEffect: false },
  health_questions_prepare: { level: "free", reversible: true, externalSideEffect: false },
  health_appointment_track: { level: "notify", reversible: true, externalSideEffect: false },
  money_subscription_list: { level: "free", reversible: true, externalSideEffect: false },
  bill_upcoming_list: { level: "free", reversible: true, externalSideEffect: false },
  bill_mark_paid: { level: "notify", reversible: true, externalSideEffect: false },
  vault_doc_search: { level: "free", reversible: true, externalSideEffect: false },
  vault_expiry_scan: { level: "free", reversible: true, externalSideEffect: false },
  calendar_event_read: { level: "free", reversible: true, externalSideEffect: false },
  daily_brief_compose: { level: "free", reversible: true, externalSideEffect: false },
  goal_create: { level: "notify", reversible: true, externalSideEffect: false },
  goal_checkin_log: { level: "notify", reversible: true, externalSideEffect: false },
  goal_list: { level: "free", reversible: true, externalSideEffect: false },
};

/**
 * Register the supplement rows on a Home policy registry (the constructor
 * already seeded HOME_POLICY_SEED). Returns the names registered, sorted.
 */
export function registerHomeTools(registry: ToolPolicyRegistry): readonly string[] {
  const registered: string[] = [];
  for (const [name, row] of Object.entries(HOME_POLICY_SUPPLEMENT)) {
    registry.register({ name, ...row });
    registered.push(name);
  }
  return registered.sort();
}

/**
 * Every Home tool as a registration record — for executors that build a
 * registry from scratch rather than from the curated seed. Seed-named tools
 * carry their seed row's traits verbatim.
 */
export function homeToolRegistrations(): readonly ToolPolicyRegistration[] {
  return HOME_TOOLS.map((tool) => ({
    name: tool.name,
    level: tool.level,
    reversible: tool.reversible,
    externalSideEffect: tool.externalSideEffect ?? false,
  }));
}

/** Names of every tool HOME_POLICY_SEED governs (for alignment checks). */
export const HOME_SEED_TOOL_NAMES: readonly string[] = Object.keys(HOME_POLICY_SEED);

/* Domain re-exports so callers can import single tools from the barrel. */
export {
  reminderCreate as reminder_create,
  reminderList as reminder_list,
  type ReminderCreateArgs,
  type ReminderListArgs,
} from "./reminders";
export {
  journalEntryWrite as journal_entry_write,
  journalReadRecent as journal_read_recent,
  type JournalWriteArgs,
  type JournalReadArgs,
} from "./journal";
export {
  peopleNotesRead as people_notes_read,
  peopleNotesWrite as people_notes_write,
  personSpecialDateAdd as person_special_date_add,
  personDoNotBringUp as person_do_not_bring_up,
  messageSend as message_send,
  type PeopleReadArgs,
  type PeopleWriteArgs,
  type SpecialDateArgs,
  type DoNotBringUpArgs,
  type MessageSendArgs,
} from "./people";
export {
  tripOptionDraft as trip_option_draft,
  tripBookingCreate as trip_booking_create,
  tripItineraryDayAdd as trip_itinerary_day_add,
  tripDelayAlertsToggle as trip_delay_alerts_toggle,
  type TripOptionArgs,
  type TripBookingArgs,
  type ItineraryDayArgs,
  type DelayAlertsArgs,
} from "./trips";
export {
  healthRecordStore as health_record_store,
  healthQuestionsPrepare as health_questions_prepare,
  healthAppointmentTrack as health_appointment_track,
  type HealthStoreArgs,
  type HealthQuestionsArgs,
  type AppointmentArgs,
} from "./health";
export {
  moneySummaryRead as money_summary_read,
  moneySubscriptionList as money_subscription_list,
  billUpcomingList as bill_upcoming_list,
  billMarkPaid as bill_mark_paid,
  paymentInitiate as payment_initiate,
  type MoneySummaryArgs,
  type SubscriptionListArgs,
  type BillUpcomingArgs,
  type BillMarkPaidArgs,
  type PaymentArgs,
} from "./money";
export {
  vaultDocPut as vault_doc_put,
  vaultDocSearch as vault_doc_search,
  vaultExpiryScan as vault_expiry_scan,
  type VaultPutArgs,
  type VaultSearchArgs,
  type VaultExpiryArgs,
} from "./vault";
export {
  calendarEventRead as calendar_event_read,
  homeCalendarEventEdit as home_calendar_event_edit,
  type CalendarReadArgs,
  type CalendarEditArgs,
} from "./calendar";
export {
  goalCreate as goal_create,
  goalCheckInLog as goal_checkin_log,
  goalList as goal_list,
  type GoalCreateArgs,
  type GoalCheckInArgs,
  type GoalListArgs,
} from "./goals";
export { dailyBriefCompose as daily_brief_compose, type BriefArgs } from "./brief";
export { offRecordChat as off_record_chat, type OffRecordArgs } from "./moments";
export { crisisResources as crisis_resources, type CrisisArgs } from "./crisis";
export * from "./support";
