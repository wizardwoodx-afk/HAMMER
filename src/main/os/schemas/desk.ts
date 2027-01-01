/**
 * SelfImpulse OS — schemas/desk
 *
 * The DESK domain model: the work execution engine's entities — clients,
 * projects, documents with append-only versions, spreadsheets with checks,
 * sandboxed code runs, research reports with verified claims, invoices,
 * email threads with triage, meetings, deadlines and reusable templates.
 * Every row is space-stamped `'desk'`; sealed `…Enc` envelopes hold real
 * content; numeric payloads that stay inside the workspace (sheet cells,
 * invoice lines) are structured and validated end-to-end.
 */

import { z } from "zod";

import type { Space } from "@/main/os/kernel/space";
import { zContentEnc, zConfidence, zCurrency, zId, zIso, type SchemaMatches } from "./zod";

/* ---------------------------------------------------------------- */
/* Money (Desk shape: {currency, value})                             */
/* ---------------------------------------------------------------- */

/** Desk money — `{currency, value}` (invoice lines, totals, rates). */
export interface MoneyValue {
  currency: string;
  value: number;
}

/** Validates `MoneyValue`. */
export const zMoneyValue = z.object({
  currency: zCurrency,
  value: z.number().min(0),
});

/* ---------------------------------------------------------------- */
/* Client                                                            */
/* ---------------------------------------------------------------- */

/** Client lifecycle. */
export type ClientStatus = "active" | "paused" | "archived";

/** How to reach a human at the client. */
export interface ClientContact {
  name: string | null;
  email: string | null;
  phone: string | null;
}

/** Commercial terms agreed with the client. */
export interface ClientTerms {
  paymentDays: number | null;
  rateCurrency: string | null;
  rateValue: number | null;
  notes: string | null;
}

/** A client of the user's practice — each owns a `cli_…` memory compartment. */
export interface Client {
  id: string;
  userId: string;
  space: "desk";
  name: string;
  contact: ClientContact;
  timezone: string | null;
  status: ClientStatus;
  terms: ClientTerms;
  /** Working preferences, e.g. 'prefers-brief-emails'. */
  preferences: string[];
  /** This client's memory compartment id (starts with the client id prefix). */
  compartment: string;
  /** Sealed notes about the relationship. */
  notesEnc: string;
  createdAt: string;
  updatedAt: string;
}

const CLIENT_STATUS_VALUES = ["active", "paused", "archived"] as const satisfies readonly ClientStatus[];
/** Validates `ClientStatus`. */
export const zClientStatus = z.enum(CLIENT_STATUS_VALUES);

/** Validates `ClientContact` — all fields optional in practice. */
export const zClientContact = z.object({
  name: z.string().min(1).nullable(),
  email: z.email().nullable(),
  phone: z.string().min(1).nullable(),
});

/** Validates `ClientTerms`. */
export const zClientTerms = z.object({
  paymentDays: z.number().int().min(0).nullable(),
  rateCurrency: zCurrency.nullable(),
  rateValue: z.number().min(0).nullable(),
  notes: z.string().min(1).nullable(),
});

/** Validates `Client` — `compartment` must be the client's own `cli_…` id. */
export const zClient = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  name: z.string().min(1),
  contact: zClientContact,
  timezone: z.string().min(1).nullable(),
  status: zClientStatus,
  terms: zClientTerms,
  preferences: z.array(z.string().min(1)),
  compartment: z.string().regex(/^cli_/, "compartment must be the client's cli_… id"),
  notesEnc: zContentEnc,
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Project                                                           */
/* ---------------------------------------------------------------- */

/** Project lifecycle. */
export type ProjectStatus = "planning" | "active" | "blocked" | "review" | "done" | "archived";

/** A milestone on the project timeline. */
export interface Milestone {
  label: string;
  /** ISO instant. */
  dueAt: string;
  doneAt: string | null;
}

/** The project timeline block. */
export interface ProjectTimeline {
  start: string | null;
  end: string | null;
  milestones: Milestone[];
}

/** A project for a client (or internal) with timeline and risks. */
export interface Project {
  id: string;
  userId: string;
  space: "desk";
  clientId: string | null;
  name: string;
  /** One-sentence definition of done. */
  goal: string;
  status: ProjectStatus;
  timeline: ProjectTimeline;
  riskNotes: string[];
  createdAt: string;
  updatedAt: string;
}

const PROJECT_STATUS_VALUES = [
  "planning",
  "active",
  "blocked",
  "review",
  "done",
  "archived",
] as const satisfies readonly ProjectStatus[];
/** Validates `ProjectStatus`. */
export const zProjectStatus = z.enum(PROJECT_STATUS_VALUES);

/** Validates `Milestone`. */
export const zMilestone = z.object({
  label: z.string().min(1),
  dueAt: zIso,
  doneAt: zIso.nullable(),
});

/** Validates `ProjectTimeline`. */
export const zProjectTimeline = z.object({
  start: zIso.nullable(),
  end: zIso.nullable(),
  milestones: z.array(zMilestone),
});

/** Validates `Project`. */
export const zProject = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  clientId: zId.nullable(),
  name: z.string().min(1),
  goal: z.string().min(1),
  status: zProjectStatus,
  timeline: zProjectTimeline,
  riskNotes: z.array(z.string().min(1)),
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Document                                                          */
/* ---------------------------------------------------------------- */

/** Document artifact kinds. */
export type DocumentKind = "proposal" | "report" | "contract_draft" | "memo" | "sow";

/** Document review state. */
export type DocumentStatus = "draft" | "in_review" | "delivered";

/** An append-only version entry in a document's history. */
export interface DocumentVersion {
  /** e.g. "v3 — pricing tightened". */
  label: string;
  at: string;
  /** Sealed snapshot of the version body. */
  textEnc: string;
  changeNote: string | null;
}

/** A document with its full version history (append-only). */
export interface Document {
  id: string;
  userId: string;
  space: "desk";
  projectId: string | null;
  clientId: string | null;
  kind: DocumentKind;
  title: string;
  /** Sealed current body. */
  currentEnc: string;
  /** Version history — new versions are appended, never rewritten. */
  versions: DocumentVersion[];
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
}

const DOCUMENT_KIND_VALUES = [
  "proposal",
  "report",
  "contract_draft",
  "memo",
  "sow",
] as const satisfies readonly DocumentKind[];
/** Validates `DocumentKind`. */
export const zDocumentKind = z.enum(DOCUMENT_KIND_VALUES);

const DOCUMENT_STATUS_VALUES = ["draft", "in_review", "delivered"] as const satisfies readonly DocumentStatus[];
/** Validates `DocumentStatus`. */
export const zDocumentStatus = z.enum(DOCUMENT_STATUS_VALUES);

/** Validates `DocumentVersion`. */
export const zDocumentVersion = z.object({
  label: z.string().min(1),
  at: zIso,
  textEnc: zContentEnc,
  changeNote: z.string().min(1).nullable(),
});

/** Validates `Document`. */
export const zDocument = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  projectId: zId.nullable(),
  clientId: zId.nullable(),
  kind: zDocumentKind,
  title: z.string().min(1),
  currentEnc: zContentEnc,
  versions: z.array(zDocumentVersion),
  status: zDocumentStatus,
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Spreadsheet                                                       */
/* ---------------------------------------------------------------- */

/** A formula cell attached to a sheet. */
export interface SpreadsheetFormula {
  /** Cell address, e.g. `D2`. */
  cell: string;
  /** Formula text, e.g. `=SUM(B2:C2)`. */
  formula: string;
  /** Computed value as text (recomputed and cross-checked on save). */
  value: string;
}

/** One sheet of a spreadsheet. */
export interface SheetSpec {
  name: string;
  /** Grid rows; every row is an array of cell strings. */
  rows: string[][];
  formulas: SpreadsheetFormula[];
}

/** A reconciliation check the sheet must pass. */
export interface SpreadsheetCheck {
  label: string;
  expected: string;
  actual: string;
  ok: boolean;
}

/** A spreadsheet — numbers the agent computed and the user can re-verify. */
export interface Spreadsheet {
  id: string;
  userId: string;
  space: "desk";
  title: string;
  sheets: SheetSpec[];
  checks: SpreadsheetCheck[];
  /** Aggregate of all checks. */
  totalsOk: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Validates `SpreadsheetFormula`. */
export const zSpreadsheetFormula = z.object({
  cell: z.string().regex(/^[A-Z]+[1-9]\d*$/, "expected a cell address like D2"),
  formula: z.string().min(1),
  value: z.string(),
});

/** Validates `SheetSpec` — rows must be arrays of cell strings. */
export const zSheetSpec = z.object({
  name: z.string().min(1),
  rows: z.array(z.array(z.string())),
  formulas: z.array(zSpreadsheetFormula),
});

/** Validates `SpreadsheetCheck`. */
export const zSpreadsheetCheck = z.object({
  label: z.string().min(1),
  expected: z.string(),
  actual: z.string(),
  ok: z.boolean(),
});

/** Validates `Spreadsheet`. */
export const zSpreadsheet = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  title: z.string().min(1),
  sheets: z.array(zSheetSpec),
  checks: z.array(zSpreadsheetCheck),
  totalsOk: z.boolean(),
  createdAt: zIso,
  updatedAt: zIso,
});

/* ---------------------------------------------------------------- */
/* CodeRun                                                           */
/* ---------------------------------------------------------------- */

/** Languages the sandbox accepts. */
export type CodeLanguage = "ts" | "js" | "python" | "shell";

/** Run lifecycle. */
export type CodeRunStatus = "queued" | "running" | "done" | "failed";

/** Where the code executed. */
export type SandboxKind = "microvm" | "sim";

/** Execution result payload. */
export interface CodeRunResult {
  stdout: string | null;
  stderr: string | null;
  exitCode: number | null;
  durationMs: number | null;
  sandbox: SandboxKind;
}

/** A sandboxed code run — code in, verified output out. */
export interface CodeRun {
  id: string;
  userId: string;
  space: "desk";
  projectId: string | null;
  language: CodeLanguage;
  /** Source text of the run (sealed at rest by the storage layer). */
  code: string;
  result: CodeRunResult;
  status: CodeRunStatus;
  /** ISO instant the run was enqueued/started. */
  at: string;
  createdAt: string;
}

const CODE_LANGUAGE_VALUES = ["ts", "js", "python", "shell"] as const satisfies readonly CodeLanguage[];
/** Validates `CodeLanguage`. */
export const zCodeLanguage = z.enum(CODE_LANGUAGE_VALUES);

const CODE_RUN_STATUS_VALUES = ["queued", "running", "done", "failed"] as const satisfies readonly CodeRunStatus[];
/** Validates `CodeRunStatus`. */
export const zCodeRunStatus = z.enum(CODE_RUN_STATUS_VALUES);

const SANDBOX_KIND_VALUES = ["microvm", "sim"] as const satisfies readonly SandboxKind[];
/** Validates `SandboxKind`. */
export const zSandboxKind = z.enum(SANDBOX_KIND_VALUES);

/** Validates `CodeRunResult`. */
export const zCodeRunResult = z.object({
  stdout: z.string().nullable(),
  stderr: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().min(0).nullable(),
  sandbox: zSandboxKind,
});

/** Validates `CodeRun`. */
export const zCodeRun = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  projectId: zId.nullable(),
  language: zCodeLanguage,
  code: z.string().min(1),
  result: zCodeRunResult,
  status: zCodeRunStatus,
  at: zIso,
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* ResearchReport                                                    */
/* ---------------------------------------------------------------- */

/** Where a source artifact came from. */
export type ResearchSourceKind = "web" | "paper" | "doc" | "expert";

/** A report section. */
export interface ResearchSection {
  heading: string;
  /** Section prose (plain in the workspace; sealed at rest). */
  text: string;
}

/** A cited source. */
export interface ResearchSource {
  title: string;
  url: string;
  accessedAt: string;
  kind: ResearchSourceKind;
}

/** A claim with its verification state — never presented as fact when unverified. */
export interface ResearchClaim {
  text: string;
  verified: boolean;
  confidence: number;
}

/** A research report with claims, sources and honest unknowns. */
export interface ResearchReport {
  id: string;
  userId: string;
  space: "desk";
  topic: string;
  sections: ResearchSection[];
  sources: ResearchSource[];
  claims: ResearchClaim[];
  /** Flags like 'claim-3-needs-primary-source' surfaced to the user. */
  unverifiedFlags: string[];
  createdAt: string;
}

const RESEARCH_SOURCE_KIND_VALUES = ["web", "paper", "doc", "expert"] as const satisfies readonly ResearchSourceKind[];
/** Validates `ResearchSourceKind`. */
export const zResearchSourceKind = z.enum(RESEARCH_SOURCE_KIND_VALUES);

/** Validates `ResearchSection`. */
export const zResearchSection = z.object({
  heading: z.string().min(1),
  text: z.string().min(1),
});

/** Validates `ResearchSource`. */
export const zResearchSource = z.object({
  title: z.string().min(1),
  url: z.url(),
  accessedAt: zIso,
  kind: zResearchSourceKind,
});

/** Validates `ResearchClaim`. */
export const zResearchClaim = z.object({
  text: z.string().min(1),
  verified: z.boolean(),
  confidence: zConfidence,
});

/** Validates `ResearchReport`. */
export const zResearchReport = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  topic: z.string().min(1),
  sections: z.array(zResearchSection),
  sources: z.array(zResearchSource),
  claims: z.array(zResearchClaim),
  unverifiedFlags: z.array(z.string().min(1)),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Invoice                                                           */
/* ---------------------------------------------------------------- */

/** Invoice lifecycle. */
export type InvoiceStatus = "draft" | "awaiting_user" | "sent" | "paid" | "overdue";

/** One billable line. */
export interface InvoiceLine {
  label: string;
  qty: number;
  /** Unit of measure, e.g. 'hour' | 'day' | 'piece'. */
  unit: string;
  unitPrice: MoneyValue;
}

/** An invoice — drafted by the agent, only ever sent by the user. */
export interface Invoice {
  id: string;
  userId: string;
  space: "desk";
  clientId: string;
  /** Human number, e.g. `INV-2027-004`. */
  number: string;
  lines: InvoiceLine[];
  total: MoneyValue;
  issuedAt: string;
  dueAt: string;
  status: InvoiceStatus;
  paidAt: string | null;
  /** Politeness reminder count sent so far. */
  remindersSent: number;
  createdAt: string;
}

const INVOICE_STATUS_VALUES = [
  "draft",
  "awaiting_user",
  "sent",
  "paid",
  "overdue",
] as const satisfies readonly InvoiceStatus[];
/** Validates `InvoiceStatus`. */
export const zInvoiceStatus = z.enum(INVOICE_STATUS_VALUES);

/** Validates `InvoiceLine`. */
export const zInvoiceLine = z.object({
  label: z.string().min(1),
  qty: z.number().min(0),
  unit: z.string().min(1),
  unitPrice: zMoneyValue,
});

/** Validates `Invoice` — `number` must look like `INV-2027-004`. */
export const zInvoice = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  clientId: zId,
  number: z.string().regex(/^INV-\d{4}-\d{3,}$/, "expected an invoice number like INV-2027-004"),
  lines: z.array(zInvoiceLine),
  total: zMoneyValue,
  issuedAt: zIso,
  dueAt: zIso,
  status: zInvoiceStatus,
  paidAt: zIso.nullable(),
  remindersSent: z.number().int().min(0),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* EmailThread                                                        */
/* ---------------------------------------------------------------- */

/** Triage category for a single email message. */
export type EmailCategory =
  | "needs_reply"
  | "fyi"
  | "action_item"
  | "client_update"
  | "other";

/** Triage priority for the thread. */
export type EmailPriority = "high" | "normal" | "low";

/** One message inside a thread. */
export interface EmailMessage {
  /** Sender address (or display form). */
  from: string;
  at: string;
  /** Sealed preview payload. */
  previewEnc: string;
  /** Unsealed one-line snippet for the thread list. */
  snippet: string | null;
  category: EmailCategory;
  /** Explicit follow-up flag (null = no triage yet). */
  followUp: boolean | null;
}

/** Thread-level triage state. */
export interface EmailTriage {
  priority: EmailPriority;
  /** Sealed draft reply the agent prepared (never sent without approval). */
  draftReplyEnc: string | null;
}

/** A client email thread, triaged by the agent, sent only by the user. */
export interface EmailThread {
  id: string;
  userId: string;
  space: "desk";
  clientId: string | null;
  subject: string;
  /** Participant addresses. */
  participants: string[];
  messages: EmailMessage[];
  /** ISO instant of the most recent message. */
  lastAt: string;
  triage: EmailTriage;
  createdAt: string;
}

const EMAIL_CATEGORY_VALUES = [
  "needs_reply",
  "fyi",
  "action_item",
  "client_update",
  "other",
] as const satisfies readonly EmailCategory[];
/** Validates `EmailCategory`. */
export const zEmailCategory = z.enum(EMAIL_CATEGORY_VALUES);

const EMAIL_PRIORITY_VALUES = ["high", "normal", "low"] as const satisfies readonly EmailPriority[];
/** Validates `EmailPriority`. */
export const zEmailPriority = z.enum(EMAIL_PRIORITY_VALUES);

/** Validates `EmailMessage`. */
export const zEmailMessage = z.object({
  from: z.string().min(1),
  at: zIso,
  previewEnc: zContentEnc,
  snippet: z.string().min(1).nullable(),
  category: zEmailCategory,
  followUp: z.boolean().nullable(),
});

/** Validates `EmailTriage`. */
export const zEmailTriage = z.object({
  priority: zEmailPriority,
  draftReplyEnc: zContentEnc.nullable(),
});

/** Validates `EmailThread`. */
export const zEmailThread = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  clientId: zId.nullable(),
  subject: z.string().min(1),
  participants: z.array(z.string().min(1)),
  messages: z.array(zEmailMessage),
  lastAt: zIso,
  triage: zEmailTriage,
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Meeting                                                            */
/* ---------------------------------------------------------------- */

/** Consent state for recording a meeting. */
export interface MeetingConsent {
  recording: boolean;
  obtained: boolean;
}

/** Who owns an action item. */
export type ActionItemOwner = "user" | "agent" | "client";

/** A meeting action item. */
export interface MeetingActionItem {
  label: string;
  owner: ActionItemOwner;
  doneAt: string | null;
}

/** A client meeting — agenda in, notes out, consent enforced. */
export interface Meeting {
  id: string;
  userId: string;
  space: "desk";
  title: string;
  clientId: string | null;
  /** ISO instant of the start. */
  at: string;
  durationMin: number;
  agenda: string[];
  /** Sealed preparation notes. */
  prepNotesEnc: string;
  consent: MeetingConsent;
  summaryEnc: string | null;
  actionItems: MeetingActionItem[];
  createdAt: string;
}

/** Validates `MeetingConsent`. */
export const zMeetingConsent = z.object({
  recording: z.boolean(),
  obtained: z.boolean(),
});

const ACTION_ITEM_OWNER_VALUES = ["user", "agent", "client"] as const satisfies readonly ActionItemOwner[];
/** Validates `ActionItemOwner`. */
export const zActionItemOwner = z.enum(ACTION_ITEM_OWNER_VALUES);

/** Validates `MeetingActionItem`. */
export const zMeetingActionItem = z.object({
  label: z.string().min(1),
  owner: zActionItemOwner,
  doneAt: zIso.nullable(),
});

/** Validates `Meeting`. */
export const zMeeting = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  title: z.string().min(1),
  clientId: zId.nullable(),
  at: zIso,
  durationMin: z.number().int().min(0),
  agenda: z.array(z.string().min(1)),
  prepNotesEnc: zContentEnc,
  consent: zMeetingConsent,
  summaryEnc: zContentEnc.nullable(),
  actionItems: z.array(zMeetingActionItem),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Deadline                                                           */
/* ---------------------------------------------------------------- */

/** Deadline severity for the work board. */
export type DeadlineSeverity = "info" | "warn" | "critical";

/** A hard deadline with dependencies the agent must respect. */
export interface Deadline {
  id: string;
  userId: string;
  space: "desk";
  projectId: string | null;
  label: string;
  /** ISO instant. */
  dueAt: string;
  severity: DeadlineSeverity;
  /** Other deadline ids gating this one. */
  dependsOn: string[];
  createdAt: string;
}

const DEADLINE_SEVERITY_VALUES = ["info", "warn", "critical"] as const satisfies readonly DeadlineSeverity[];
/** Validates `DeadlineSeverity`. */
export const zDeadlineSeverity = z.enum(DEADLINE_SEVERITY_VALUES);

/** Validates `Deadline`. */
export const zDeadline = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  projectId: zId.nullable(),
  label: z.string().min(1),
  dueAt: zIso,
  severity: zDeadlineSeverity,
  dependsOn: z.array(zId),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Template                                                           */
/* ---------------------------------------------------------------- */

/** Template families. */
export type TemplateKind = "document" | "playbook" | "checklist" | "email";

/** One step of a template. */
export interface TemplateStep {
  label: string;
  /** Sealed step detail (prompts, snippets). */
  detailEnc: string | null;
}

/** A reusable template/playbook the agent follows. */
export interface Template {
  id: string;
  userId: string;
  space: "desk";
  kind: TemplateKind;
  title: string;
  steps: TemplateStep[];
  usageCount: number;
  lastUsedAt: string | null;
  createdAt: string;
}

const TEMPLATE_KIND_VALUES = ["document", "playbook", "checklist", "email"] as const satisfies readonly TemplateKind[];
/** Validates `TemplateKind`. */
export const zTemplateKind = z.enum(TEMPLATE_KIND_VALUES);

/** Validates `TemplateStep`. */
export const zTemplateStep = z.object({
  label: z.string().min(1),
  detailEnc: zContentEnc.nullable(),
});

/** Validates `Template`. */
export const zTemplate = z.object({
  id: zId,
  userId: zId,
  space: z.literal("desk"),
  kind: zTemplateKind,
  title: z.string().min(1),
  steps: z.array(zTemplateStep),
  usageCount: z.number().int().min(0),
  lastUsedAt: zIso.nullable(),
  createdAt: zIso,
});

/* ---------------------------------------------------------------- */
/* Compile-time guards: zod output ⇄ interface                       */
/* ---------------------------------------------------------------- */

const _guardClient: SchemaMatches<Client, z.infer<typeof zClient>> = true;
const _guardClientContact: SchemaMatches<ClientContact, z.infer<typeof zClientContact>> = true;
const _guardClientTerms: SchemaMatches<ClientTerms, z.infer<typeof zClientTerms>> = true;
const _guardProject: SchemaMatches<Project, z.infer<typeof zProject>> = true;
const _guardProjectTimeline: SchemaMatches<ProjectTimeline, z.infer<typeof zProjectTimeline>> = true;
const _guardMilestone: SchemaMatches<Milestone, z.infer<typeof zMilestone>> = true;
const _guardDocument: SchemaMatches<Document, z.infer<typeof zDocument>> = true;
const _guardDocumentVersion: SchemaMatches<DocumentVersion, z.infer<typeof zDocumentVersion>> = true;
const _guardSpreadsheet: SchemaMatches<Spreadsheet, z.infer<typeof zSpreadsheet>> = true;
const _guardSheetSpec: SchemaMatches<SheetSpec, z.infer<typeof zSheetSpec>> = true;
const _guardSpreadsheetFormula: SchemaMatches<SpreadsheetFormula, z.infer<typeof zSpreadsheetFormula>> = true;
const _guardSpreadsheetCheck: SchemaMatches<SpreadsheetCheck, z.infer<typeof zSpreadsheetCheck>> = true;
const _guardCodeRun: SchemaMatches<CodeRun, z.infer<typeof zCodeRun>> = true;
const _guardCodeRunResult: SchemaMatches<CodeRunResult, z.infer<typeof zCodeRunResult>> = true;
const _guardResearchReport: SchemaMatches<ResearchReport, z.infer<typeof zResearchReport>> = true;
const _guardResearchSection: SchemaMatches<ResearchSection, z.infer<typeof zResearchSection>> = true;
const _guardResearchSource: SchemaMatches<ResearchSource, z.infer<typeof zResearchSource>> = true;
const _guardResearchClaim: SchemaMatches<ResearchClaim, z.infer<typeof zResearchClaim>> = true;
const _guardInvoice: SchemaMatches<Invoice, z.infer<typeof zInvoice>> = true;
const _guardInvoiceLine: SchemaMatches<InvoiceLine, z.infer<typeof zInvoiceLine>> = true;
const _guardEmailThread: SchemaMatches<EmailThread, z.infer<typeof zEmailThread>> = true;
const _guardEmailMessage: SchemaMatches<EmailMessage, z.infer<typeof zEmailMessage>> = true;
const _guardEmailTriage: SchemaMatches<EmailTriage, z.infer<typeof zEmailTriage>> = true;
const _guardMeeting: SchemaMatches<Meeting, z.infer<typeof zMeeting>> = true;
const _guardMeetingConsent: SchemaMatches<MeetingConsent, z.infer<typeof zMeetingConsent>> = true;
const _guardMeetingActionItem: SchemaMatches<MeetingActionItem, z.infer<typeof zMeetingActionItem>> = true;
const _guardDeadline: SchemaMatches<Deadline, z.infer<typeof zDeadline>> = true;
const _guardTemplate: SchemaMatches<Template, z.infer<typeof zTemplate>> = true;
const _guardTemplateStep: SchemaMatches<TemplateStep, z.infer<typeof zTemplateStep>> = true;
const _guardMoneyValue: SchemaMatches<MoneyValue, z.infer<typeof zMoneyValue>> = true;
