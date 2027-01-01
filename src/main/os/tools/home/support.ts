/**
 * SelfImpulse OS — tools/home/support
 *
 * Shared plumbing for every Home-space tool: the Home table-name set (the
 * full binding table map lives in tools/home/index.ts), typed table handles
 * per entity, the keyring-backed seal/open pair for `…Enc` fields, the
 * content-blind audit writer, the `guarded()` run wrapper that converts
 * thrown OsErrors into ToolErrResult, approval staging/lookup for the
 * external-effect tools (bookings, payments, messages) and small formatting
 * helpers. Tools reach the store ONLY through ToolContext.store; this module
 * never imports anything from the Desk space — the wall forbids it.
 */

import { osConfig } from "@/main/os/kernel/config";
import { isoPlusDays, parseIsoMs, relativeFrom } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import { OsError, toOsError, type OsErrorCode } from "@/main/os/kernel/errors";
import { canonicalJson, hashArgs } from "@/main/os/policy/approval";
import type { ApprovalPreviewData } from "@/main/os/policy/types";
import { keyringFor, type SpaceKeyring } from "@/main/os/wall/keys";
import type { ApprovalRecord, AuditEntry } from "@/main/os/schemas/shared";
import type {
  Bill,
  Goal,
  HealthRecord,
  JournalEntry,
  Moment,
  Person,
  Reminder,
  Trip,
  VaultDoc,
} from "@/main/os/schemas/home";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";
import type { ToolContext, ToolErrResult, ToolResult, ToolStoreAccess } from "@/main/os/tools/types";

/* ---------------------------------------------------------------- */
/* Table names + typed handles                                       */
/* ---------------------------------------------------------------- */

/** Home entity tables this tool suite owns (see index.ts for the full map). */
export const HOME_TABLE_NAMES = [
  "people",
  "journal",
  "trips",
  "health",
  "bills",
  "vault",
  "reminders",
  "goals",
  "moments",
  "calendar_events",
] as const;

/** Union of the Home entity table names. */
export type HomeTableName = (typeof HOME_TABLE_NAMES)[number];

/**
 * Table handle for a Home-space table name. `SpaceStore.table` is typed to
 * the shared TABLES union, but the engine accepts any string name; this one
 * sanctioned widening is the single cast every Home tool and seed goes
 * through, so the convention stays auditable in one place.
 */
export function tableFor<R extends { id: string }>(
  store: ToolStoreAccess | SpaceStore,
  name: HomeTableName | string,
): SpaceTable<R> {
  return (store as ToolStoreAccess).table<R>(name);
}

/** People graph table (`people`). */
export function peopleOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Person> {
  return tableFor<Person>(store, "people");
}

/** Journal entries table (`journal`). */
export function journalOf(store: ToolStoreAccess | SpaceStore): SpaceTable<JournalEntry> {
  return tableFor<JournalEntry>(store, "journal");
}

/** Trips table (`trips`). */
export function tripsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Trip> {
  return tableFor<Trip>(store, "trips");
}

/** Health records table (`health`). */
export function healthOf(store: ToolStoreAccess | SpaceStore): SpaceTable<HealthRecord> {
  return tableFor<HealthRecord>(store, "health");
}

/** Bills table (`bills`). */
export function billsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Bill> {
  return tableFor<Bill>(store, "bills");
}

/** Vault document metadata table (`vault`; bytes live in `files`). */
export function vaultOf(store: ToolStoreAccess | SpaceStore): SpaceTable<VaultDoc> {
  return tableFor<VaultDoc>(store, "vault");
}

/** Reminders table (`reminders`). */
export function remindersOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Reminder> {
  return tableFor<Reminder>(store, "reminders");
}

/** Goals table (`goals`). */
export function goalsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Goal> {
  return tableFor<Goal>(store, "goals");
}

/** Moments table (`moments` — ephemeral captures, off-record rows dropped after the reply). */
export function momentsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<Moment> {
  return tableFor<Moment>(store, "moments");
}

/** Shared audit table (`audit`). */
export function auditOf(store: ToolStoreAccess | SpaceStore): SpaceTable<AuditEntry> {
  return tableFor<AuditEntry>(store, "audit");
}

/** Shared approvals table (`approvals`). */
export function approvalsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<ApprovalRecord> {
  return tableFor<ApprovalRecord>(store, "approvals");
}

/** Shared conversations table (`conversations` — the off-record mode lives here). */
export function conversationsOf(store: ToolStoreAccess | SpaceStore): SpaceTable<import("@/main/os/schemas/shared").Conversation> {
  return tableFor<import("@/main/os/schemas/shared").Conversation>(store, "conversations");
}

/** Shared notifications table (`notifications` — blind title, sealed body). */
export function notificationsOf(
  store: ToolStoreAccess | SpaceStore,
): SpaceTable<import("@/main/os/schemas/shared").NotificationRecord> {
  return tableFor<import("@/main/os/schemas/shared").NotificationRecord>(store, "notifications");
}

/** Shared files table (`files` — sealed bytes for vault documents). */
export function filesOf(store: ToolStoreAccess | SpaceStore): SpaceTable<import("@/main/os/schemas/shared").FileRecord> {
  return tableFor<import("@/main/os/schemas/shared").FileRecord>(store, "files");
}

/* ---------------------------------------------------------------- */
/* Calendar events (local Home shape, `calendar_events` table)        */
/* ---------------------------------------------------------------- */

/**
 * A personal calendar event row. There is no CalendarEvent entity in the
 * frozen schema files, so the Home suite owns this local shape; the shared
 * `schedules` table stays reserved for cron-driven standing instructions.
 */
export interface CalendarEvent {
  id: string;
  userId: string;
  space: "home";
  title: string;
  /** ISO instant the event starts. */
  at: string;
  durationMin: number;
  location: string | null;
  /** Sealed free-form notes. */
  notesEnc: string;
  /** 'home' for hand-entered events, 'connector' once a calendar is linked. */
  source: "home" | "connector";
  createdAt: string;
  updatedAt: string;
}

/** Calendar events table (`calendar_events`). */
export function calendarOf(store: ToolStoreAccess | SpaceStore): SpaceTable<CalendarEvent> {
  return tableFor<CalendarEvent>(store, "calendar_events");
}

/* ---------------------------------------------------------------- */
/* Sealing, time, money, copy helpers                                */
/* ---------------------------------------------------------------- */

/** The Home space keyring (derived from `osConfig().keySecret`, cached). */
export function homeRing(): SpaceKeyring {
  return keyringFor("home", osConfig().keySecret);
}

/** Seal plaintext into an `…Enc` envelope with the Home keyring. */
export function seal(plaintext: string): string {
  return homeRing().seal(plaintext);
}

/** Open a Home-sealed envelope (throws crypto_failure on tamper). */
export function openEnv(envelope: string): string {
  return homeRing().open(envelope);
}

/** Current ISO instant — every Home tool reads time through this helper. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Calendar day `YYYY-MM-DD` of an ISO instant. */
export function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

/** "the 14th" ordinal-day label used in date-correction copy. */
export function dayWord(iso: string): string {
  const day = Number.parseInt(iso.slice(8, 10), 10);
  if (!Number.isFinite(day) || day < 1 || day > 31) return "an upcoming day";
  const rem10 = day % 10;
  const rem100 = day % 100;
  const suffix = rem10 === 1 && rem100 !== 11 ? "st" : rem10 === 2 && rem100 !== 12 ? "nd" : rem10 === 3 && rem100 !== 13 ? "rd" : "th";
  return `the ${day}${suffix}`;
}

/** Deterministic "4,120" grouping without locale dependence. */
function groupDigits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const [intPart, decPart] = String(rounded).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return decPart ? `${grouped}.${decPart}` : grouped;
}

/** "INR 4,120" plain money text; null for an absent amount. */
export function moneyText(amount: number | null | undefined, currency: string): string | null {
  if (amount === null || amount === undefined) return null;
  return `${currency} ${groupDigits(amount)}`;
}

/** Relative due label ("in 3d", "2d ago") against the current instant. */
export function dueWord(iso: string): string {
  return relativeFrom(nowIso(), iso);
}

/** Add whole days to an ISO instant (expiry windows, follow-ups). */
export function plusDays(iso: string, days: number): string {
  return isoPlusDays(iso, days);
}

/* ---------------------------------------------------------------- */
/* Tool run plumbing                                                 */
/* ---------------------------------------------------------------- */

/**
 * Run wrapper for every Home tool body: returned ToolErrResults pass
 * through untouched, thrown OsErrors become ToolErrResult instead of
 * escaping into the loop, and unexpected throws wrap as internal errors.
 */
export async function guarded(body: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await body();
  } catch (error) {
    return { ok: false, error: toOsError(error) };
  }
}

/** ToolErrResult factory for tools that fail without throwing. */
export function toolError(code: OsErrorCode, message: string, opts?: { tool?: string }): ToolErrResult {
  return {
    ok: false,
    error: new OsError(code, message, opts?.tool ? { tool: opts.tool } : undefined),
  };
}

/**
 * Content-blind audit row for a tool write: action name + ids only, never
 * content. Actor is 'agent' — tools run on the agent side of the loop.
 */
export async function writeAudit(
  tctx: ToolContext,
  action: string,
  objectRef: string,
  result: "ok" | "refused" | "error" = "ok",
): Promise<void> {
  const entry: AuditEntry = {
    id: newId.auditId(),
    userId: tctx.ctx.userId,
    space: "home",
    actor: "agent",
    action,
    objectRef,
    result,
    createdAt: nowIso(),
  };
  await auditOf(tctx.store).put(entry);
}

/** ApprovalPreviewData with the optional members defaulted to null. */
export function previewOf(
  headline: string,
  extra: {
    recipient?: string | null;
    amountOrCount?: string | null;
    reversible?: boolean;
    dataDestination?: string | null;
  } = {},
): ApprovalPreviewData {
  return {
    headline,
    recipient: extra.recipient ?? null,
    amountOrCount: extra.amountOrCount ?? null,
    reversible: extra.reversible ?? true,
    dataDestination: extra.dataDestination ?? null,
  };
}

/* ---------------------------------------------------------------- */
/* Approval staging for external-effect tools                         */
/* ---------------------------------------------------------------- */

/**
 * Stage a PENDING approval row bound to sha256(canonicalJson(args)) in the
 * shared approvals table — the proposal half of a confirm/unlock tool. The
 * user's decision (via the approval lifecycle) is what later licenses the
 * real effect; this row records exactly what was proposed, never content
 * beyond the structured preview.
 */
export async function stageApproval(
  tctx: ToolContext,
  tool: string,
  args: unknown,
  preview: ApprovalPreviewData,
  strength: "single" | "with_unlock",
): Promise<{ approval: ApprovalRecord; argsHash: string }> {
  const argsHash = hashArgs(args);
  const expiresAt = new Date(Date.now() + osConfig().limits.approvalTtlMs).toISOString();
  const approval: ApprovalRecord = {
    id: newId.approvalId(),
    taskId: null,
    userId: tctx.ctx.userId,
    space: "home",
    tool,
    argsHash,
    previewJson: canonicalJson(preview),
    status: "pending",
    expiresAt,
    decidedAt: null,
    decidedBy: null,
    createdAt: nowIso(),
  };
  await approvalsOf(tctx.store).put(approval);
  void strength; // recorded in the preview copy; the lifecycle owns enforcement
  return { approval, argsHash };
}

/**
 * Find an APPROVED, unexpired approval bound to exactly these args — the
 * post-approval re-run branch: when the loop re-invokes the same call after
 * the user approved it, the tool may execute the real effect.
 */
export async function approvedFor(
  tctx: ToolContext,
  tool: string,
  args: unknown,
): Promise<ApprovalRecord | null> {
  const rows = await approvalsOf(tctx.store).find({ where: { tool, argsHash: hashArgs(args) } });
  const nowMs = Date.now();
  return rows.find((row) => row.status === "approved" && (parseIsoMs(row.expiresAt) ?? 0) > nowMs) ?? null;
}

/* ---------------------------------------------------------------- */
/* Cross-tool resolvers                                              */
/* ---------------------------------------------------------------- */

/** Relation words the people tools map onto Person kinds. */
const RELATION_KINDS: Readonly<Record<string, Person["kind"]>> = {
  mom: "family",
  mum: "family",
  mother: "family",
  dad: "family",
  father: "family",
  family: "family",
  brother: "family",
  sister: "family",
  partner: "partner",
  girlfriend: "partner",
  boyfriend: "partner",
  wife: "partner",
  husband: "partner",
  friend: "friend",
};

/**
 * Resolve a person by id, then by case-insensitive exact name (the `name`
 * arg wins over `who`), then by relation word mapped onto a Person kind.
 * Null when nothing matches — callers decide between graceful empty answers
 * and not_found errors.
 */
export async function resolvePerson(
  store: ToolStoreAccess | SpaceStore,
  args: { personId?: string | null; name?: string | null; who?: string | null; relation?: string | null },
): Promise<Person | null> {
  if (args.personId) {
    return await peopleOf(store).get(args.personId);
  }
  const people = await peopleOf(store).all();
  const needle = (args.name ?? args.who ?? "").trim().toLowerCase();
  if (needle) {
    const exact = people.find((person) => person.name.toLowerCase() === needle);
    if (exact) return exact;
  }
  const relation = (args.relation ?? args.who ?? "").trim().toLowerCase();
  const kind = RELATION_KINDS[relation];
  if (kind) {
    return people.find((person) => person.kind === kind) ?? null;
  }
  return null;
}

/** Resolve a trip by id, else the most recently created trip (any status). */
export async function resolveTrip(
  store: ToolStoreAccess | SpaceStore,
  args: { tripId?: string | null },
): Promise<Trip | null> {
  if (args.tripId) {
    return await tripsOf(store).get(args.tripId);
  }
  return await latestOf(tripsOf(store));
}

/** Newest row by `createdAt` descending; null when the table is empty. */
export async function latestOf<R extends { id: string }>(table: SpaceTable<R>): Promise<R | null> {
  const rows = await table.find({ orderBy: { field: "createdAt", order: "desc" }, limit: 1 });
  return rows[0] ?? null;
}

/** Newest row matching `where`, by `createdAt` descending. */
export async function latestBy<R extends { id: string }>(
  table: SpaceTable<R>,
  where: Record<string, unknown>,
): Promise<R | null> {
  const rows = await table.find({ where, orderBy: { field: "createdAt", order: "desc" }, limit: 1 });
  return rows[0] ?? null;
}

/** Case-insensitive contains match used by bill/person lookups by name. */
export function nameMatches(haystack: string, needle: string | null | undefined): boolean {
  if (!needle) return false;
  return haystack.toLowerCase().includes(needle.trim().toLowerCase());
}
