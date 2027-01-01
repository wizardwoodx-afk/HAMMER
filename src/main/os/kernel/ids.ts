/**
 * SelfImpulse OS — kernel/ids
 *
 * Prefixed, sortable, collision-safe identifiers for every OS entity.
 * Prefixes are the data model's spoken language: an id like `mem_9f3a…`
 * self-documents in audit rows and API payloads without leaking content.
 */

import { randomBytes } from "node:crypto";

export type OsId = string;

const ALPHABET = "0123456789abcdef";

/** Generate `<prefix>_<8 hex chars>` (16^8 ≈ 4.3 billion values per prefix). */
export function osId(prefix: string): OsId {
  const bytes = randomBytes(8);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % 16];
  return `${prefix}_${out}`;
}

/** Entity id prefixes — one row per table family in the data model. */
export const ID_PREFIXES = {
  user: "usr",
  conversation: "cnv",
  message: "msg",
  memory: "mem",
  file: "fil",
  connection: "con",
  task: "tsk",
  approval: "apr",
  schedule: "sch",
  audit: "adt",
  notification: "ntf",
  // Home space
  person: "prs",
  journal: "jnl",
  trip: "trp",
  health: "hlt",
  bill: "bll",
  vaultDoc: "vlt",
  reminder: "rem",
  goal: "gol",
  moment: "mnt",
  // Desk space
  client: "cli",
  project: "prj",
  document: "doc",
  sheet: "sht",
  codeRun: "run",
  research: "rsr",
  invoice: "inv",
  emailThread: "eml",
  meeting: "mtg",
  deadline: "dln",
  template: "tpl",
  // Platform
  bridgeAudit: "brg",
  checkpoint: "ckp",
  token: "tok",
  key: "key",
} as const;

export type IdPrefix = (typeof ID_PREFIXES)[keyof typeof ID_PREFIXES];

/** Typed convenience generators used across services. */
export const newId = {
  userId: () => osId(ID_PREFIXES.user),
  conversationId: () => osId(ID_PREFIXES.conversation),
  messageId: () => osId(ID_PREFIXES.message),
  memoryId: () => osId(ID_PREFIXES.memory),
  fileId: () => osId(ID_PREFIXES.file),
  connectionId: () => osId(ID_PREFIXES.connection),
  taskId: () => osId(ID_PREFIXES.task),
  approvalId: () => osId(ID_PREFIXES.approval),
  scheduleId: () => osId(ID_PREFIXES.schedule),
  auditId: () => osId(ID_PREFIXES.audit),
  notificationId: () => osId(ID_PREFIXES.notification),
  personId: () => osId(ID_PREFIXES.person),
  journalId: () => osId(ID_PREFIXES.journal),
  tripId: () => osId(ID_PREFIXES.trip),
  healthId: () => osId(ID_PREFIXES.health),
  billId: () => osId(ID_PREFIXES.bill),
  vaultDocId: () => osId(ID_PREFIXES.vaultDoc),
  reminderId: () => osId(ID_PREFIXES.reminder),
  goalId: () => osId(ID_PREFIXES.goal),
  momentId: () => osId(ID_PREFIXES.moment),
  clientId: () => osId(ID_PREFIXES.client),
  projectId: () => osId(ID_PREFIXES.project),
  documentId: () => osId(ID_PREFIXES.document),
  sheetId: () => osId(ID_PREFIXES.sheet),
  codeRunId: () => osId(ID_PREFIXES.codeRun),
  researchId: () => osId(ID_PREFIXES.research),
  invoiceId: () => osId(ID_PREFIXES.invoice),
  emailThreadId: () => osId(ID_PREFIXES.emailThread),
  meetingId: () => osId(ID_PREFIXES.meeting),
  deadlineId: () => osId(ID_PREFIXES.deadline),
  templateId: () => osId(ID_PREFIXES.template),
  bridgeAuditId: () => osId(ID_PREFIXES.bridgeAudit),
  checkpointId: () => osId(ID_PREFIXES.checkpoint),
  token: () => osId(ID_PREFIXES.token),
};

/** RFC-ish trace id for cross-log correlation. */
export function newTraceId(): string {
  return osId("trc");
}

/** Deterministic id used for idempotency keys (hash of stable inputs). */
export function idempotencyKey(parts: readonly string[]): string {
  const joined = parts.join("\u241F"); /* ␟ unit separator */
  return `idem_${Buffer.from(joined).toString("base64url").slice(0, 24)}`;
}
