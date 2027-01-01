/**
 * SelfImpulse OS — seeds/desk
 *
 * Rich, curated demo data for the Desk space: 3 clients (Northwind Studios,
 * Halcyon Labs, Brightpath Co) each with their own memory compartment, 4
 * projects (one blocked), 3 documents (a proposal with real version
 * history), 2 spreadsheets (one with the classic totals mismatch — sheet
 * computes 48,200 but states 45,200), 2 research reports, 3 invoices
 * (draft / sent unpaid / overdue), 4 email threads (needs_reply, fyi,
 * action_item, client_update), 3 meetings (one upcoming WITHOUT recording
 * consent), 5 deadlines (one critical, one overdue) and 3 templates — plus
 * 4 compartmented memories through the real memory service.
 *
 * Idempotent: a 'seed.desk.v1' audit marker makes re-seeding a no-op.
 * Every row is validated against its zod schema before it is stored, and
 * every content-bearing field is sealed with the Desk keyring.
 */

import { isoPlusDays, systemClock, type Clock } from "@/main/os/kernel/clock";
import { osConfig } from "@/main/os/kernel/config";
import { newId } from "@/main/os/kernel/ids";
import { memoryFor } from "@/main/os/memory";
import type { MemoryWriteProposal } from "@/main/os/schemas/shared";
import { parseWith } from "@/main/os/schemas/zod";
import {
  zClient,
  zDeadline,
  zDocument,
  zEmailThread,
  zInvoice,
  zMeeting,
  zProject,
  zResearchReport,
  zSpreadsheet,
  zTemplate,
} from "@/main/os/schemas/desk";
import type {
  Client,
  Deadline,
  Document,
  EmailThread,
  Invoice,
  Meeting,
  Project,
  ResearchReport,
  Spreadsheet,
  Template,
} from "@/main/os/schemas/desk";
import { zAuditEntry } from "@/main/os/schemas/zod";
import type { AuditEntry } from "@/main/os/schemas/shared";
import type { SpaceStore, SpaceTable } from "@/main/os/storage";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";

/** Options for `seedDesk`. */
export interface SeedDeskOpts {
  /** Clock the demo dates hang off (default: system clock → live demo). */
  clock?: Clock;
  /** userId stamped on every row (default 'usr_local', the runtime user). */
  userId?: string;
}

/** What `seedDesk` reports back. */
export interface DeskSeedSummary {
  /** False when the seed marker already exists (no-op re-run). */
  seeded: boolean;
  /** Row counts per table actually written. */
  counts: Record<string, number>;
  /** Present when the seed was skipped. */
  reason?: string;
}

const SEED_MARKER = "seed.desk.v1";

/** Typed table handle widened to the Desk table names (the engine keys by string). */
function tableOf<R extends { id: string }>(store: SpaceStore, name: string): SpaceTable<R> {
  return store.table<R>(name as Parameters<SpaceStore["table"]>[0]);
}


/* ---------------------------------------------------------------- */
/* Curated row builders (zod-validated, keyring-sealed)              */
/* ---------------------------------------------------------------- */

/** Seal one piece of content with the Desk keyring. */
function sealer(ring: SpaceKeyring): (text: string) => string {
  return (text: string): string => ring.seal(text);
}

function buildClient(userId: string, now: string, seal: (t: string) => string, spec: {
  name: string;
  contactName: string;
  email: string;
  phone: string | null;
  timezone: string;
  paymentDays: number;
  rateCurrency: string;
  rateValue: number;
  termsNote: string;
  preferences: string[];
  notes: string;
}): Client {
  const id = newId.clientId();
  const client: Client = {
    id,
    userId,
    space: "desk",
    name: spec.name,
    contact: { name: spec.contactName, email: spec.email, phone: spec.phone },
    timezone: spec.timezone,
    status: "active",
    terms: {
      paymentDays: spec.paymentDays,
      rateCurrency: spec.rateCurrency,
      rateValue: spec.rateValue,
      notes: spec.termsNote,
    },
    preferences: spec.preferences,
    compartment: id,
    notesEnc: seal(spec.notes),
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zClient, client);
}

function buildProject(userId: string, now: string, clientId: string | null, spec: {
  name: string;
  goal: string;
  status: Project["status"];
  startInDays: number | null;
  endInDays: number | null;
  milestones: Array<{ label: string; dueInDays: number; doneInDays: number | null }>;
  riskNotes: string[];
}): Project {
  const project: Project = {
    id: newId.projectId(),
    userId,
    space: "desk",
    clientId,
    name: spec.name,
    goal: spec.goal,
    status: spec.status,
    timeline: {
      start: spec.startInDays === null ? null : isoPlusDays(now, spec.startInDays),
      end: spec.endInDays === null ? null : isoPlusDays(now, spec.endInDays),
      milestones: spec.milestones.map((milestone) => ({
        label: milestone.label,
        dueAt: isoPlusDays(now, milestone.dueInDays),
        doneAt: milestone.doneInDays === null ? null : isoPlusDays(now, milestone.doneInDays),
      })),
    },
    riskNotes: spec.riskNotes,
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zProject, project);
}

function buildDocument(userId: string, now: string, seal: (t: string) => string, spec: {
  title: string;
  kind: Document["kind"];
  projectId: string | null;
  clientId: string | null;
  status: Document["status"];
  versions: Array<{ daysAgo: number; body: string; note: string | null }>;
}): Document {
  const document: Document = {
    id: newId.documentId(),
    userId,
    space: "desk",
    projectId: spec.projectId,
    clientId: spec.clientId,
    kind: spec.kind,
    title: spec.title,
    currentEnc: seal(spec.versions[spec.versions.length - 1].body),
    versions: spec.versions.map((version, index) => ({
      label: `v${index + 1}${version.note !== null ? ` — ${version.note}` : ""}`,
      at: isoPlusDays(now, -version.daysAgo),
      textEnc: seal(version.body),
      changeNote: version.note,
    })),
    status: spec.status,
    createdAt: isoPlusDays(now, -spec.versions[0].daysAgo),
    updatedAt: isoPlusDays(now, -spec.versions[spec.versions.length - 1].daysAgo),
  };
  return parseWith(zDocument, document);
}

function buildSpreadsheet(userId: string, now: string, spec: {
  title: string;
  sheetName: string;
  header: string[];
  lines: string[][];
  /** Stated grand total — deliberately wrong in the classic demo. */
  statedTotal: string;
}): Spreadsheet {
  const rows = [spec.header, ...spec.lines];
  const formulas = spec.lines.map((line, index) => {
    const row = index + 2;
    return {
      cell: `D${row}`,
      formula: `=B${row}*C${row}`,
      value: line[3],
    };
  });
  const computedTotal = String(
    spec.lines.reduce((sum, line) => sum + Number(line[1]) * Number(line[2]), 0)
  );
  const spreadsheet: Spreadsheet = {
    id: newId.sheetId(),
    userId,
    space: "desk",
    title: spec.title,
    sheets: [{ name: spec.sheetName, rows, formulas }],
    checks: [
      {
        label: "Grand total equals line sums",
        expected: computedTotal,
        actual: spec.statedTotal,
        ok: computedTotal === spec.statedTotal,
      },
    ],
    totalsOk: computedTotal === spec.statedTotal,
    createdAt: now,
    updatedAt: now,
  };
  return parseWith(zSpreadsheet, spreadsheet);
}

function buildResearchReport(userId: string, now: string, spec: {
  topic: string;
  sections: Array<{ heading: string; text: string }>;
  sources: Array<{ title: string; url: string; kind: ResearchReport["sources"][number]["kind"] }>;
  claims: Array<{ text: string; verified: boolean; confidence: number }>;
}): ResearchReport {
  const report: ResearchReport = {
    id: newId.researchId(),
    userId,
    space: "desk",
    topic: spec.topic,
    sections: spec.sections,
    sources: spec.sources.map((source) => ({
      title: source.title,
      url: source.url,
      accessedAt: isoPlusDays(now, -1),
      kind: source.kind,
    })),
    claims: spec.claims,
    unverifiedFlags: spec.claims
      .map((claim, index) => (claim.verified ? null : `claim-${index + 1}-needs-primary-source`))
      .filter((flag): flag is string => flag !== null),
    createdAt: now,
  };
  return parseWith(zResearchReport, report);
}

function buildInvoice(userId: string, now: string, clientId: string, year: string, seq: number, spec: {
  lines: Array<{ label: string; qty: number; unit: string; currency: string; value: number }>;
  status: Invoice["status"];
  issuedDaysAgo: number;
  dueInDays: number;
  remindersSent: number;
}): Invoice {
  const totalValue = spec.lines.reduce((sum, line) => sum + line.qty * line.value, 0);
  const currency = spec.lines[0].currency;
  const invoice: Invoice = {
    id: newId.invoiceId(),
    userId,
    space: "desk",
    clientId,
    number: `INV-${year}-${String(seq).padStart(3, "0")}`,
    lines: spec.lines.map((line) => ({
      label: line.label,
      qty: line.qty,
      unit: line.unit,
      unitPrice: { currency: line.currency, value: line.value },
    })),
    total: { currency, value: Math.round(totalValue * 100) / 100 },
    issuedAt: isoPlusDays(now, -spec.issuedDaysAgo),
    dueAt: isoPlusDays(now, spec.dueInDays),
    status: spec.status,
    paidAt: spec.status === "paid" ? isoPlusDays(now, -1) : null,
    remindersSent: spec.remindersSent,
    createdAt: isoPlusDays(now, -spec.issuedDaysAgo),
  };
  return parseWith(zInvoice, invoice);
}

function buildEmailThread(userId: string, now: string, seal: (t: string) => string, spec: {
  clientId: string | null;
  subject: string;
  participants: string[];
  messages: Array<{
    from: string;
    daysAgo: number;
    preview: string;
    snippet: string | null;
    category: EmailThread["messages"][number]["category"];
    followUp: boolean | null;
  }>;
  priority: EmailThread["triage"]["priority"];
  draftReply: string | null;
}): EmailThread {
  const thread: EmailThread = {
    id: newId.emailThreadId(),
    userId,
    space: "desk",
    clientId: spec.clientId,
    subject: spec.subject,
    participants: spec.participants,
    messages: spec.messages.map((message) => ({
      from: message.from,
      at: isoPlusDays(now, -message.daysAgo),
      previewEnc: seal(message.preview),
      snippet: message.snippet,
      category: message.category,
      followUp: message.followUp,
    })),
    lastAt: isoPlusDays(now, -spec.messages[spec.messages.length - 1].daysAgo),
    triage: {
      priority: spec.priority,
      draftReplyEnc: spec.draftReply === null ? null : seal(spec.draftReply),
    },
    createdAt: isoPlusDays(now, -spec.messages[0].daysAgo),
  };
  return parseWith(zEmailThread, thread);
}

function buildMeeting(userId: string, now: string, seal: (t: string) => string, spec: {
  title: string;
  clientId: string | null;
  inDays: number;
  durationMin: number;
  agenda: string[];
  prep: string;
  consent: { recording: boolean; obtained: boolean };
  summary: string | null;
  actionItems: Array<{ label: string; owner: Meeting["actionItems"][number]["owner"]; doneInDays: number | null }>;
}): Meeting {
  const meeting: Meeting = {
    id: newId.meetingId(),
    userId,
    space: "desk",
    title: spec.title,
    clientId: spec.clientId,
    at: isoPlusDays(now, spec.inDays),
    durationMin: spec.durationMin,
    agenda: spec.agenda,
    prepNotesEnc: seal(spec.prep),
    consent: spec.consent,
    summaryEnc: spec.summary === null ? null : seal(spec.summary),
    actionItems: spec.actionItems.map((item) => ({
      label: item.label,
      owner: item.owner,
      doneAt: item.doneInDays === null ? null : isoPlusDays(now, item.doneInDays),
    })),
    createdAt: now,
  };
  return parseWith(zMeeting, meeting);
}

function buildDeadline(userId: string, now: string, spec: {
  label: string;
  projectId: string | null;
  dueInDays: number;
  severity: Deadline["severity"];
  dependsOn: string[];
}): Deadline {
  const deadline: Deadline = {
    id: newId.deadlineId(),
    userId,
    space: "desk",
    projectId: spec.projectId,
    label: spec.label,
    dueAt: isoPlusDays(now, spec.dueInDays),
    severity: spec.severity,
    dependsOn: spec.dependsOn,
    createdAt: now,
  };
  return parseWith(zDeadline, deadline);
}

function buildTemplate(userId: string, now: string, seal: (t: string) => string, spec: {
  kind: Template["kind"];
  title: string;
  steps: Array<{ label: string; detail: string | null }>;
  usageCount: number;
  lastUsedInDays: number | null;
}): Template {
  const template: Template = {
    id: newId.templateId(),
    userId,
    space: "desk",
    kind: spec.kind,
    title: spec.title,
    steps: spec.steps.map((step) => ({
      label: step.label,
      detailEnc: step.detail === null ? null : seal(step.detail),
    })),
    usageCount: spec.usageCount,
    lastUsedAt: spec.lastUsedInDays === null ? null : isoPlusDays(now, -spec.lastUsedInDays),
    createdAt: now,
  };
  return parseWith(zTemplate, template);
}

/* ---------------------------------------------------------------- */
/* seedDesk                                                           */
/* ---------------------------------------------------------------- */

/**
 * Seed the Desk space with the curated demo data (idempotent via the
 * 'seed.desk.v1' audit marker). All dates hang off the provided clock
 * (default: system clock — the demo stays 'live'), all content is sealed
 * with the Desk keyring, all rows are zod-validated, and memories go
 * through the real memory service so compartments apply.
 */
export async function seedDesk(store: SpaceStore, opts: SeedDeskOpts = {}): Promise<DeskSeedSummary> {
  const clock = opts.clock ?? systemClock;
  const userId = opts.userId ?? "usr_local";
  const now = clock.iso();
  const year = now.slice(0, 4);
  const seal = sealer(keyringFor("desk", osConfig().keySecret));
  const counts: Record<string, number> = {};

  const audit = store.table<AuditEntry>("audit");
  const marker = await audit.first({ action: SEED_MARKER, space: "desk" });
  if (marker !== null) {
    return { seeded: false, counts: {}, reason: `desk seed already present (${SEED_MARKER} marker found)` };
  }

  /* ---- clients ------------------------------------------------- */

  const northwind = buildClient(userId, now, seal, {
    name: "Northwind Studios",
    contactName: "Ava Lindqvist",
    email: "ava@northwind.studio",
    phone: "+46 8 555 0192",
    timezone: "Europe/Stockholm",
    paymentDays: 30,
    rateCurrency: "EUR",
    rateValue: 120,
    termsNote: "Net 30 after delivery",
    preferences: ["prefers-brief-emails", "invoices-to-billing-address"],
    notes:
      "Northwind Studios: Ava Lindqvist is the decision maker. Prefers brief emails. " +
      "Rebrand phase 2 is the active engagement; proposal v2 is under review. " +
      "Invoices go to billing@northwind.studio.",
  });
  const halcyon = buildClient(userId, now, seal, {
    name: "Halcyon Labs",
    contactName: "Dr. Ines Mehta",
    email: "ines@halcyonlabs.io",
    phone: "+49 30 555 7781",
    timezone: "Europe/Berlin",
    paymentDays: 14,
    rateCurrency: "EUR",
    rateValue: 95,
    termsNote: "Net 14 after delivery",
    preferences: ["morning-calls-only"],
    notes:
      "Halcyon Labs: Ines wants a written summary after every call. Pipeline v2 is " +
      "blocked on dataset access approval. Stack: Python 3.11, Postgres 16.",
  });
  const brightpath = buildClient(userId, now, seal, {
    name: "Brightpath Co",
    contactName: "Tomás Rivera",
    email: "tomas@brightpath.co",
    phone: "+1 646 555 0110",
    timezone: "America/New_York",
    paymentDays: 45,
    rateCurrency: "USD",
    rateValue: 110,
    termsNote: "Net 45, wire transfer",
    preferences: ["no-pdf-attachments", "weekly-digest-ok"],
    notes:
      "Brightpath Co: Tomás countersigns contracts himself. Advisory retainer capped at " +
      "8h/week. Contract countersign is pending.",
  });
  const clients = tableOf<Client>(store, "clients");
  for (const client of [northwind, halcyon, brightpath]) await clients.put(client);
  counts.clients = 3;

  /* ---- projects (one blocked) ---------------------------------- */

  const rebrand = buildProject(userId, now, northwind.id, {
    name: "Northwind rebrand — phase 2",
    goal: "Deliver the brand guide and web assets by the mid-February milestone",
    status: "active",
    startInDays: -20,
    endInDays: 24,
    milestones: [
      { label: "Design sign-off", dueInDays: 7, doneInDays: null },
      { label: "Web assets complete", dueInDays: 18, doneInDays: null },
      { label: "Go-live", dueInDays: 23, doneInDays: null },
    ],
    riskNotes: ["Key contact traveling for one week mid-project", "Final pricing depends on the Q1 budget sheet"],
  });
  const pipeline = buildProject(userId, now, halcyon.id, {
    name: "Halcyon pipeline v2",
    goal: "Cut ingestion latency below 10 minutes end-to-end",
    status: "blocked",
    startInDays: -10,
    endInDays: 30,
    milestones: [
      { label: "Dataset access approval", dueInDays: 6, doneInDays: null },
      { label: "Ingest rebuild complete", dueInDays: 12, doneInDays: null },
    ],
    riskNotes: ["Blocked: dataset access approval still pending", "Upstream API is rate-limited during business hours"],
  });
  const advisory = buildProject(userId, now, brightpath.id, {
    name: "Brightpath advisory retainer",
    goal: "Keep the analytics stack healthy, capped at 8h/week",
    status: "active",
    startInDays: -45,
    endInDays: 90,
    milestones: [{ label: "Monthly report #1", dueInDays: 9, doneInDays: null }],
    riskNotes: [],
  });
  const tooling = buildProject(userId, now, null, {
    name: "Internal — Desk tooling refresh",
    goal: "Templates and checklists in place before Q2",
    status: "planning",
    startInDays: 2,
    endInDays: null,
    milestones: [],
    riskNotes: [],
  });
  const projects = tableOf<Project>(store, "projects");
  for (const project of [rebrand, pipeline, advisory, tooling]) await projects.put(project);
  counts.projects = 4;

  /* ---- documents (proposal with version history) -------------- */

  const proposalV1 =
    "Q1 proposal v1 — Northwind Studios.\nScope: brand guide and web assets.\nPricing: TBD.";
  const proposalV2 =
    "Q1 proposal v2 — Northwind Studios.\nScope: brand guide and web assets, timeline 6 weeks.\n" +
    "Pricing: EUR 48,200 total (see the Q1 budget sheet). Payment net 30.";
  const proposal = buildDocument(userId, now, seal, {
    title: "Q1 proposal — Northwind Studios",
    kind: "proposal",
    projectId: rebrand.id,
    clientId: northwind.id,
    status: "in_review",
    versions: [
      { daysAgo: 6, body: proposalV1, note: "first draft" },
      { daysAgo: 2, body: proposalV2, note: "pricing aligned with the budget sheet" },
    ],
  });
  const contract = buildDocument(userId, now, seal, {
    title: "Retainer contract draft — Halcyon Labs",
    kind: "contract_draft",
    projectId: pipeline.id,
    clientId: halcyon.id,
    status: "draft",
    versions: [
      {
        daysAgo: 4,
        body:
          "Retainer contract draft v1 — Halcyon Labs.\n14-day payment terms, EUR 95/h.\n" +
          "Dataset access clause pending.",
        note: null,
      },
    ],
  });
  const memo = buildDocument(userId, now, seal, {
    title: "Q1 memo — Brightpath advisory",
    kind: "memo",
    projectId: advisory.id,
    clientId: brightpath.id,
    status: "delivered",
    versions: [
      {
        daysAgo: 7,
        body:
          "Q1 memo — Brightpath advisory.\nStack healthy; ingestion latency within cap.\n" +
          "Hours: 31 of the monthly cap.",
        note: null,
      },
    ],
  });
  const documents = tableOf<Document>(store, "documents");
  for (const document of [proposal, contract, memo]) await documents.put(document);
  counts.documents = 3;

  /* ---- spreadsheets (the classic mismatch lives here) ----------- */

  const budget = buildSpreadsheet(userId, now, {
    title: "Q1 budget — Northwind",
    sheetName: "Budget",
    header: ["Item", "Qty", "Unit price", "Line total"],
    lines: [
      ["Brand audit", "2", "4000", "8000"],
      ["Visual identity", "1", "12000", "12000"],
      ["Web design sprint", "2", "9500", "19000"],
      ["Copywriting", "1", "9200", "9200"],
    ],
    // The sheet genuinely computes 48200 — but the stated total says 45200.
    statedTotal: "45200",
  });
  const estimate = buildSpreadsheet(userId, now, {
    title: "Halcyon pipeline estimate",
    sheetName: "Estimate",
    header: ["Task", "Days", "Rate", "Total"],
    lines: [
      ["Ingest service", "10", "950", "9500"],
      ["Transform layer", "6", "950", "5700"],
      ["Validation suite", "4", "900", "3600"],
    ],
    statedTotal: "18800",
  });
  const sheets = tableOf<Spreadsheet>(store, "sheets");
  for (const sheet of [budget, estimate]) await sheets.put(sheet);
  counts.sheets = 2;

  /* ---- research ------------------------------------------------ */

  const competitorLandscape = buildResearchReport(userId, now, {
    topic: "Northwind competitor landscape — first pass",
    sections: [
      { heading: "Scope", text: "First pass over the Northwind competitive set; nothing verified yet." },
      {
        heading: "What leads suggest",
        text: "Leads suggest three themes worth checking: studio positioning, pricing bands, and recent client wins. Each needs a primary source.",
      },
      { heading: "Open questions", text: "Which competitors ship in Q1, and at what price points — unverified." },
    ],
    sources: [
      { title: "Web search — Northwind competitor set (verify before citing)", url: "https://duckduckgo.com/?q=northwind+studios+competitors", kind: "web" },
      { title: "Wikipedia search — brand strategy (orientation only)", url: "https://en.wikipedia.org/wiki/Special:Search?search=brand+strategy", kind: "web" },
      { title: "Google Scholar — studio positioning (papers gate)", url: "https://scholar.google.com/scholar?q=studio+positioning", kind: "web" },
    ],
    claims: [
      { text: "Leads suggest at least three studios compete in the same band — needs a primary source.", verified: false, confidence: 0.5 },
      { text: "Leads suggest pricing moved up in the last year — needs a primary source.", verified: false, confidence: 0.4 },
      { text: "Leads suggest two competitors added web design sprints — needs a primary source.", verified: false, confidence: 0.45 },
    ],
  });
  const aiActTracking = buildResearchReport(userId, now, {
    topic: "EU AI Act tracking for Halcyon SMB SaaS",
    sections: [
      { heading: "Scope", text: "What a small SaaS like Halcyon must track under the EU AI Act." },
      {
        heading: "What the rules say",
        text: "Transparency duties apply from Aug 2026 for general-purpose systems (verified against the official journal summary).",
      },
      { heading: "Open questions", text: "Whether internal tools count as limited-risk systems is still contested — unverified." },
    ],
    sources: [
      { title: "EU AI Act — official journal summary", url: "https://eur-lex.europa.eu/ai-act-summary", kind: "web" },
      { title: "Compliance notes for SMB providers", url: "https://example.org/smb-ai-act-notes", kind: "web" },
      { title: "Oversight burdens in deployed ML systems", url: "https://arxiv.org/abs/2027.01234", kind: "web" },
    ],
    claims: [
      { text: "Transparency duties apply from Aug 2026 for general-purpose systems", verified: true, confidence: 0.9 },
      { text: "Penalties scale with company headcount, not revenue — needs a primary source.", verified: false, confidence: 0.45 },
      { text: "Most SMB duties land in 2027 — needs a primary source.", verified: false, confidence: 0.55 },
    ],
  });
  const research = tableOf<ResearchReport>(store, "research");
  for (const report of [competitorLandscape, aiActTracking]) await research.put(report);
  counts.research = 2;

  /* ---- invoices (draft / sent unpaid / overdue) ---------------- */

  const invoiceDraftRow = buildInvoice(userId, now, northwind.id, year, 1, {
    lines: [
      { label: "Rebrand phase 2 — sprint 1", qty: 1, unit: "sprint", currency: "EUR", value: 16000 },
      { label: "Copywriting", qty: 1, unit: "piece", currency: "EUR", value: 9200 },
    ],
    status: "awaiting_user",
    issuedDaysAgo: 1,
    dueInDays: 29,
    remindersSent: 0,
  });
  const invoiceSent = buildInvoice(userId, now, halcyon.id, year, 2, {
    lines: [
      { label: "Pipeline engineering", qty: 18, unit: "hour", currency: "EUR", value: 95 },
      { label: "Latency review", qty: 4, unit: "hour", currency: "EUR", value: 95 },
    ],
    status: "sent",
    issuedDaysAgo: 10,
    dueInDays: 4,
    remindersSent: 0,
  });
  const invoiceOverdue = buildInvoice(userId, now, brightpath.id, year, 3, {
    lines: [{ label: "Advisory hours — month", qty: 40, unit: "hour", currency: "USD", value: 110 }],
    status: "overdue",
    issuedDaysAgo: 50,
    dueInDays: -5,
    remindersSent: 2,
  });
  const invoices = tableOf<Invoice>(store, "invoices");
  for (const invoice of [invoiceDraftRow, invoiceSent, invoiceOverdue]) await invoices.put(invoice);
  counts.invoices = 3;

  /* ---- email threads (needs_reply / fyi / action_item / update) */

  const proposalThread = buildEmailThread(userId, now, seal, {
    clientId: northwind.id,
    subject: "Feedback on v2 proposal — Northwind",
    participants: ["ava@northwind.studio", "me@work.example"],
    messages: [
      {
        from: "me@work.example",
        daysAgo: 4,
        preview: "Sent the updated proposal v2 with the pricing table.",
        snippet: "Sent the updated proposal v2 with the pricing table.",
        category: "other",
        followUp: null,
      },
      {
        from: "ava@northwind.studio",
        daysAgo: 1,
        preview:
          "Can you align section 4 pricing with the Q1 budget sheet? The numbers read " +
          "45,200 there but 48,200 in the proposal.",
        snippet: "Section 4 pricing doesn't match the budget sheet.",
        category: "needs_reply",
        followUp: true,
      },
    ],
    priority: "high",
    draftReply: null,
  });
  const fyiThread = buildEmailThread(userId, now, seal, {
    clientId: halcyon.id,
    subject: "FYI — new analytics lead at Halcyon",
    participants: ["ines@halcyonlabs.io", "me@work.example"],
    messages: [
      {
        from: "ines@halcyonlabs.io",
        daysAgo: 2,
        preview: "FYI: our new analytics lead starts Monday; loop them into the pipeline reviews.",
        snippet: "New analytics lead starts Monday.",
        category: "fyi",
        followUp: false,
      },
    ],
    priority: "low",
    draftReply: null,
  });
  const redlinesThread = buildEmailThread(userId, now, seal, {
    clientId: brightpath.id,
    subject: "Redlines on the retainer contract — Brightpath",
    participants: ["tomas@brightpath.co", "me@work.example"],
    messages: [
      {
        from: "tomas@brightpath.co",
        daysAgo: 2,
        preview: "Redlined sections 3 and 7 attached in the reply; need your comments by Friday.",
        snippet: "Redlined sections 3 and 7 attached.",
        category: "action_item",
        followUp: true,
      },
    ],
    priority: "normal",
    draftReply:
      "Draft: Thanks Tomás — reviewing the redlines on sections 3 and 7 today; comments by Friday.",
  });
  const updateThread = buildEmailThread(userId, now, seal, {
    clientId: northwind.id,
    subject: "Northwind project update — week 3",
    participants: ["ava@northwind.studio", "me@work.example"],
    messages: [
      {
        from: "ava@northwind.studio",
        daysAgo: 5,
        preview: "Weekly update: design reviews on track; branding workshop moved to Thursday.",
        snippet: "Design reviews on track; workshop moved.",
        category: "client_update",
        followUp: false,
      },
    ],
    priority: "normal",
    draftReply: null,
  });
  const emails = tableOf<EmailThread>(store, "emails");
  for (const thread of [proposalThread, fyiThread, redlinesThread, updateThread]) await emails.put(thread);
  counts.emails = 4;

  /* ---- meetings (one upcoming WITHOUT recording consent) ------ */

  const checkpoint = buildMeeting(userId, now, seal, {
    title: "Northwind checkpoint — week 3",
    clientId: northwind.id,
    inDays: 2,
    durationMin: 30,
    agenda: ["Review latency dashboard", "Agree on rollout order", "Assign migration owners", "Next steps and owners"],
    prep: "Prep: pull the proposal v2 status and the Q1 budget sheet; open decisions on pricing alignment.",
    consent: { recording: false, obtained: false },
    summary: null,
    actionItems: [],
  });
  const kickoff = buildMeeting(userId, now, seal, {
    title: "Halcyon pipeline kickoff",
    clientId: halcyon.id,
    inDays: -8,
    durationMin: 60,
    agenda: ["Review latency dashboard", "Agree on rollout order", "Assign migration owners"],
    prep: "Prep: latency numbers, upstream API rate limits, dataset access approval state.",
    consent: { recording: true, obtained: true },
    summary:
      "Kickoff: agreed rollout order — ingest, transform, validation. Ines owns dataset access " +
      "approval; we draft the dependency map by Friday.",
    actionItems: [
      { label: "Share staging access", owner: "client", doneInDays: null },
      { label: "Draft the rollout plan", owner: "agent", doneInDays: 3 },
      { label: "Confirm contract redlines", owner: "user", doneInDays: null },
    ],
  });
  const advisoryReview = buildMeeting(userId, now, seal, {
    title: "Brightpath advisory review",
    clientId: brightpath.id,
    inDays: 9,
    durationMin: 45,
    agenda: ["Sprint recap", "Blockers", "Next week's cap"],
    prep: "Prep: hours vs the 8h/week cap, overdue invoice INV-003 status, countersign chase.",
    consent: { recording: false, obtained: false },
    summary: null,
    actionItems: [],
  });
  const meetings = tableOf<Meeting>(store, "meetings");
  for (const meeting of [checkpoint, kickoff, advisoryReview]) await meetings.put(meeting);
  counts.meetings = 3;

  /* ---- deadlines (one critical, one overdue, one dependency trap) - */

  const brandAudit = buildDeadline(userId, now, {
    label: "Brand audit results from subcontractor",
    projectId: rebrand.id,
    dueInDays: 5,
    severity: "info",
    dependsOn: [],
  });
  const deadlines = tableOf<Deadline>(store, "deadlines");
  const deadlineRows = [
    // The critical one — gated by a dependency landing AFTER it (no slack).
    buildDeadline(userId, now, {
      label: "Proposal v2 to Northwind",
      projectId: rebrand.id,
      dueInDays: 2,
      severity: "critical",
      dependsOn: [brandAudit.id],
    }),
    brandAudit,
    buildDeadline(userId, now, {
      label: "Halcyon dataset access approval",
      projectId: pipeline.id,
      dueInDays: 6,
      severity: "info",
      dependsOn: [],
    }),
    buildDeadline(userId, now, {
      label: "Brightpath quarterly advisory report",
      projectId: advisory.id,
      dueInDays: 21,
      severity: "info",
      dependsOn: [],
    }),
    buildDeadline(userId, now, {
      label: "Contract countersign — Brightpath",
      projectId: advisory.id,
      dueInDays: -3,
      severity: "warn",
      dependsOn: [],
    }),
  ];
  for (const deadline of deadlineRows) await deadlines.put(deadline);
  counts.deadlines = 5;

  /* ---- templates ---------------------------------------------- */

  const proposalSkeleton = buildTemplate(userId, now, seal, {
    kind: "document",
    title: "Proposal skeleton — 6 sections",
    steps: [
      { label: "Problem", detail: "State the client's problem in their words, one paragraph." },
      { label: "Approach", detail: "Method, phases and why this approach." },
      { label: "Timeline", detail: "Weeks, milestones, and review gates." },
      { label: "Team", detail: null },
      { label: "Pricing", detail: "Line items that sum exactly — re-add before sending." },
      { label: "Terms", detail: "Payment days, currency, and the net terms on file." },
    ],
    usageCount: 12,
    lastUsedInDays: 6,
  });
  const weeklyDigest = buildTemplate(userId, now, seal, {
    kind: "playbook",
    title: "Weekly client digest",
    steps: [
      { label: "Pull the project board", detail: null },
      { label: "Draft a 5-line digest", detail: null },
      { label: "Cross-check every number", detail: "Re-add totals from source rows; never paste stated numbers." },
      { label: "Confirm recipient before sending", detail: null },
    ],
    usageCount: 7,
    lastUsedInDays: 3,
  });
  const deliveryChecklist = buildTemplate(userId, now, seal, {
    kind: "checklist",
    title: "Pre-delivery verification checklist",
    steps: [
      { label: "Numbers re-added from source", detail: null },
      { label: "Names and dates checked", detail: null },
      { label: "Assumptions listed", detail: null },
      { label: "Unverified items flagged", detail: null },
    ],
    usageCount: 19,
    lastUsedInDays: 1,
  });
  const templates = tableOf<Template>(store, "templates");
  for (const template of [proposalSkeleton, weeklyDigest, deliveryChecklist]) await templates.put(template);
  counts.templates = 3;

  /* ---- memories (through the real memory service) ------------- */

  const memory = memoryFor("desk", store, { clock, userId });
  const proposals: MemoryWriteProposal[] = [
    {
      type: "client",
      content:
        "Northwind Studios: Ava Lindqvist is the decision maker; prefers brief emails; " +
        "invoices to billing@northwind.studio; net 30 terms.",
      sourceKind: "user",
      sourceRef: null,
      sensitivity: "normal",
      confidence: 0.9,
      compartment: northwind.id,
    },
    {
      type: "project",
      content:
        "Northwind rebrand phase 2: definition of done is delivery of the brand guide and " +
        "web assets by the mid-February milestone.",
      sourceKind: "user",
      sourceRef: rebrand.id,
      sensitivity: "normal",
      confidence: 0.9,
      compartment: northwind.id,
    },
    {
      type: "method",
      content: "Proposal template runs six sections: problem, approach, timeline, team, pricing, terms.",
      sourceKind: "user",
      sourceRef: proposalSkeleton.id,
      sensitivity: "normal",
      confidence: 0.85,
      compartment: null,
    },
    {
      type: "open_loop",
      content:
        "Brightpath: awaiting contract countersign from Tomás; promised to nudge if not " +
        "returned within two weeks.",
      sourceKind: "user",
      sourceRef: null,
      sensitivity: "normal",
      confidence: 0.85,
      compartment: brightpath.id,
    },
  ];
  let written = 0;
  for (const proposal of proposals) {
    const result = await memory.proposeWrite(proposal, { offRecord: false });
    if (result.status === "written") written += 1;
  }
  counts.memories = written;

  /* ---- seed marker (idempotency) ------------------------------- */

  const markerRow: AuditEntry = {
    id: newId.auditId(),
    userId,
    space: "desk",
    actor: "system",
    action: SEED_MARKER,
    objectRef: `seed-desk-${Object.keys(counts).length}-tables`,
    result: "ok",
    createdAt: now,
  };
  await audit.put(parseWith(zAuditEntry, markerRow));

  return { seeded: true, counts };
}
