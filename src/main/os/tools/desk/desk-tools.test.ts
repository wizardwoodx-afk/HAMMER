/**
 * SelfImpulse OS — tools/desk/desk-tools.test
 *
 * The Desk tool suite: board roundtrips, append-only document versions,
 * genuine spreadsheet recomputation (the 48,200 vs 45,200 demo), honest
 * research reports, money-math invoice totals, deadline escalation, the
 * never-sends email law, connector refusals — plus the structural sweep:
 * every tool parses its sample args and previews a headline, seed levels
 * match DESK_POLICY_SEED verbatim, and registerDeskTools registers rows.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { systemClock } from "@/main/os/kernel/clock";
import { newId, newTraceId } from "@/main/os/kernel/ids";
import { osConfig } from "@/main/os/kernel/config";
import { keyringFor } from "@/main/os/wall/keys";
import { DESK_POLICY_SEED, ToolPolicyRegistry } from "@/main/os/policy/registry";
import type { TableName } from "@/main/os/schemas/shared";
import type { AuditEntry } from "@/main/os/schemas/shared";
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
import { seedDesk } from "@/main/os/seeds/desk";
import { closeAll, testStore } from "@/main/os/storage";
import type { SpaceStore } from "@/main/os/storage";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { setDeskConnectorHook } from "./external";
import { DESK_TOOLS, DESK_POLICY_SUPPLEMENT, registerDeskTools } from "./index";
import { openDesk } from "./support";

/* ------------------------------------------------------------------ */
/* Harness                                                             */
/* ------------------------------------------------------------------ */

/** One-shot capability stub (the executor mints the real ones). */
function capabilityFor(tool: string) {
  return {
    token: `cap_${newId.token()}`,
    issuedFor: tool,
    expiresAt: systemClock.iso(),
    consume() {
      /* one-shot */
    },
    revoked: false,
  };
}

/** Build a ToolContext over a store (space-bound, desk only). */
function tctxFor(store: SpaceStore): ToolContext {
  return {
    ctx: { space: "desk", userId: "usr_local", sessionId: "ses_test", traceId: newTraceId() },
    store: {
      table: <R extends { id: string }>(name: string) => store.table<R>(name as TableName),
    },
    capability: capabilityFor("test"),
  };
}

/** Open a fresh desk store + context. */
async function freshDesk(): Promise<{ store: SpaceStore; tctx: ToolContext }> {
  const store = await testStore("desk");
  return { store, tctx: tctxFor(store) };
}

/** Find a tool by canonical name (unknown names do not exist). */
function toolByName(name: string): ToolDef {
  const tool = DESK_TOOLS.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`tool '${name}' not found in DESK_TOOLS`);
  return tool;
}

/** Parse + run one tool with args (the way the executor does). */
async function runTool(name: string, args: unknown, tctx: ToolContext): Promise<ToolResult> {
  const tool = toolByName(name);
  const parsed = tool.input.parse(args);
  return tool.run(parsed, tctx);
}

/** Assert a ToolResult is ok and return it narrowed. */
function expectOk(result: ToolResult): { summary: string; data?: Record<string, unknown> } {
  if (!result.ok) throw new Error(`expected ok result, got: ${result.error.message}`);
  return result;
}

/** Sample args for every tool (the sim planner's exact shapes included). */
const TOOL_SAMPLES: Record<string, unknown> = {
  task_board_update: { action: "add", title: "Call Ana", due: "2027-01-06T09:00:00.000Z", priority: "normal" },
  task_board_read: { status: "queued" },
  task_checkpoint_note: { taskId: "tsk_00000001", note: "progress: 3 steps done" },
  document_create_version: { title: "Pricing memo", changeSummary: "initial draft (document_draft)", body: "" },
  document_read_current: { title: "Pricing memo" },
  document_list: {},
  document_status_set: { docId: "doc_00000001", status: "in_review" },
  spreadsheet_formula_check: { sheet: "sample", formula: null, range: null },
  spreadsheet_create: { title: "Hours — week 2", rows: [["Task", "Days"], ["Review", "1"]] },
  spreadsheet_totals_check: { title: "sample" },
  research_run: { topic: "EU packaging rules", maxSources: 5, depth: "standard" },
  research_source_add: { reportId: "rsr_00000001", title: "Vendor pricing page", url: "https://example.com/pricing" },
  research_claim_verify_flag: { reportId: "rsr_00000001", claimIndex: 0, verified: true },
  code_run_sandbox: { language: "python", snippet: "", timeoutMs: 5000 },
  code_review_notes: { code: 'console.log("x")' },
  client_notes_read: { client: "Northwind Studios" },
  client_notes_update: { client: "Northwind Studios", notes: "Prefers Thursday calls." },
  client_terms_update: { client: "Halcyon Labs", paymentDays: 21 },
  client_compartment_new: { name: "Fjord Analytics", contactEmail: "kari@fjordanalytics.no" },
  project_create: { name: "Website relaunch — Fjord", goal: "Ship a 6-page marketing site" },
  project_timeline_edit: {
    projectId: "prj_00000001",
    end: "2027-03-01T00:00:00.000Z",
    milestoneLabel: "Staging handover",
    milestoneDueAt: "2027-02-20T00:00:00.000Z",
  },
  project_milestone_complete: { projectId: "prj_00000001", milestoneIndex: 0 },
  deadline_risk_scan: { horizonDays: 14, includeDone: false },
  deadline_create: { label: "Send Q1 invoices", dueAt: "2027-01-15T00:00:00.000Z", severity: "warn" },
  email_draft: { to: "Ava Lindqvist", tone: "professional", about: ["proposal"] },
  email_triage_scan: { folder: "inbox", unreadOnly: true, limit: 25 },
  email_followup_track: { threadId: "eml_00000001", followUp: true },
  email_send: { to: "ava@northwind.studio", subject: "Pricing alignment", body: "Aligned." },
  meeting_agenda_draft: { meeting: "Northwind sync", durationMinutes: 30, attendees: ["Ava"] },
  meeting_summary_write: { meetingId: "mtg_00000001", summary: "Agreed on the rollout order." },
  meeting_action_items: { meetingId: "mtg_00000001", labels: ["Share staging access"] },
  invoice_draft: { client: "Northwind Studios", amount: null, currency: "EUR", period: "last_month" },
  invoice_mark_sent: { invoiceNumber: "INV-2027-001", sentAt: null },
  invoice_unpaid_list: {},
  template_save: { kind: "playbook", title: "Client onboarding digest" },
  template_use: { title: "Proposal skeleton — 6 sections" },
  file_share: { docId: "doc_00000001", to: "ava@northwind.studio" },
  slack_post: { channel: "#clients", message: "Proposal v2 is under review." },
  github_push: { repo: "acme/pipeline", branch: "main", commitMessage: "chore: seed data" },
  deploy_or_sign: { target: "staging", kind: "deploy" },
  self_permission_edit: {},
  audit_log_edit: {},
  memory_bulk_delete: {},
};


/** Widen SpaceStore.table to the Desk table names (the engine keys by string). */
function tableOf<R extends { id: string }>(
  store: SpaceStore,
  name: string
): import("@/main/os/storage/types").SpaceTable<R> {
  return store.table<R>(name as Parameters<SpaceStore["table"]>[0]);
}

afterAll(async () => {
  await closeAll();
});

/* ------------------------------------------------------------------ */
/* Unit behaviour — fresh store per test                                */
/* ------------------------------------------------------------------ */

describe("desk tools — unit behaviour (fresh stores)", () => {
  it("task_board_update roundtrips: create → read → update by id", async () => {
    const { store, tctx } = await freshDesk();
    const created = expectOk(await runTool("task_board_update", { goal: "Draft the Q1 proposal", status: "running" }, tctx));
    const taskId = created.data?.taskId as string;
    expect(taskId).toMatch(/^tsk_/);
    expect(created.summary).toContain(taskId);

    const board = expectOk(await runTool("task_board_read", { status: "running" }, tctx));
    expect((board.data?.tasks as Array<{ id: string }>).some((row) => row.id === taskId)).toBe(true);

    const tasks = store.table<import("@/main/os/schemas/shared").TaskRecord>("tasks");
    const row = await tasks.get(taskId);
    expect(row?.status).toBe("running");
    expect(row?.goal).toBe("Draft the Q1 proposal");

    expectOk(await runTool("task_board_update", { taskId, status: "done" }, tctx));
    const done = await tasks.get(taskId);
    expect(done?.status).toBe("done");
    expect(done?.finishedAt).not.toBeNull();
  });

  it("task_board_update accepts the planner's argument shape (title/action/priority)", async () => {
    const { store, tctx } = await freshDesk();
    const plannerArgs = TOOL_SAMPLES.task_board_update;
    const tool = toolByName("task_board_update");
    const parsed = tool.input.parse(plannerArgs);
    const result = expectOk(await tool.run(parsed, tctx));
    const tasks = store.table<import("@/main/os/schemas/shared").TaskRecord>("tasks");
    const row = await tasks.get(result.data?.taskId as string);
    expect(row?.goal).toBe("Call Ana");
    expect(row?.status).toBe("queued");
  });

  it("task_checkpoint_note stores a sealed checkpoint and links it", async () => {
    const { store, tctx } = await freshDesk();
    const created = expectOk(await runTool("task_board_update", { goal: "Long task" }, tctx));
    const taskId = created.data?.taskId as string;

    const noted = expectOk(await runTool("task_checkpoint_note", { taskId, note: "step 3 complete" }, tctx));
    const checkpointId = noted.data?.checkpointId as string;
    expect(checkpointId).toMatch(/^ckp_/);

    const checkpoints = store.table<import("@/main/os/schemas/shared").CheckpointRecord>("checkpoints");
    const checkpoint = await checkpoints.get(checkpointId);
    expect(checkpoint?.taskId).toBe(taskId);
    // Sealed at rest — the note is recoverable ONLY through the keyring.
    expect(openDesk(checkpoint?.stateEnc ?? "")).toBe("step 3 complete");
    const tasks = store.table<import("@/main/os/schemas/shared").TaskRecord>("tasks");
    const task = await tasks.get(taskId);
    expect(task?.checkpointRef).toBe(checkpointId);
  });

  it("document_create_version appends a version, updates current, preserves history", async () => {
    const { store, tctx } = await freshDesk();
    const first = expectOk(
      await runTool("document_create_version", { title: "Pricing memo", draft: "first body" }, tctx)
    );
    expect(first.data?.versions).toBe(1);
    const docId = first.data?.docId as string;

    const second = expectOk(
      await runTool("document_create_version", { title: "Pricing memo", draft: "second body", changeSummary: "tightened" }, tctx)
    );
    expect(second.data?.versions).toBe(2);

    const documents = tableOf<Document>(store, "documents");
    const doc = (await documents.get(docId))!;
    expect(doc.versions).toHaveLength(2);
    expect(doc.versions[0].textEnc).not.toBe(doc.versions[1].textEnc);
    // Append-only: the old snapshot is still readable and unchanged.
    expect(openDesk(doc.versions[0].textEnc)).toBe("first body");
    expect(openDesk(doc.versions[1].textEnc)).toBe("second body");
    expect(openDesk(doc.currentEnc)).toBe("second body");
    expect(doc.versions[1].label).toBe("v2");
  });

  it("code_run_sandbox refuses dangerous shell and records the refusal", async () => {
    const { store, tctx } = await freshDesk();
    const result = await runTool("code_run_sandbox", { language: "shell", code: "rm -rf /" }, tctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("policy_denied");
      expect(result.error.message).toContain("sandbox policy: command refused");
    }
    const runs = await tableOf<import("@/main/os/schemas/desk").CodeRun>(store, "code_runs").all();
    const refused = runs.find((run) => run.result.stderr === "sandbox policy: command refused");
    expect(refused?.status).toBe("failed");
  });

  it("code_run_sandbox genuinely computes arithmetic", async () => {
    const { store, tctx } = await freshDesk();
    const result = expectOk(await runTool("code_run_sandbox", { language: "ts", code: "2*(3+4)" }, tctx));
    expect(result.data?.stdout).toBe("14");
    const runs = await tableOf<import("@/main/os/schemas/desk").CodeRun>(store, "code_runs").all();
    expect(runs[0]?.status).toBe("done");
    expect(runs[0]?.result.sandbox).toBe("sim");
  });

  it("code_run_sandbox records 'no execution' for richer code", async () => {
    const { tctx } = await freshDesk();
    const result = expectOk(await runTool("code_run_sandbox", { language: "python", snippet: "import antigravity" }, tctx));
    expect(result.data?.stdout).toBe("sim sandbox: no execution");
    expect(result.data?.exitCode).toBe(0);
  });

  it("external-effect tools refuse without a connector session", async () => {
    const { tctx } = await freshDesk();
    setDeskConnectorHook(null);
    for (const [name, args] of Object.entries({
      email_send: TOOL_SAMPLES.email_send,
      slack_post: TOOL_SAMPLES.slack_post,
      github_push: TOOL_SAMPLES.github_push,
      file_share: TOOL_SAMPLES.file_share,
      deploy_or_sign: TOOL_SAMPLES.deploy_or_sign,
    })) {
      const result = await runTool(name, args, tctx);
      expect(result.ok, name).toBe(false);
      if (!result.ok) {
        expect(result.error.code, name).toBe("policy_denied");
        expect(result.error.message, name).toContain("awaiting connector");
      }
    }
  });

  it("a connector hook can take over an external tool (and clear cleanly)", async () => {
    const { tctx } = await freshDesk();
    setDeskConnectorHook(() => ({ ok: true, summary: "sent via connector stub" }));
    try {
      const result = await runTool("file_share", { docId: "doc_1", to: "ava@northwind.studio" }, tctx);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.summary).toBe("sent via connector stub");
    } finally {
      setDeskConnectorHook(null);
    }
    const after = await runTool("file_share", { docId: "doc_1" }, tctx);
    expect(after.ok).toBe(false);
  });

  it("sealed tools always refuse (self permission / audit / bulk delete)", async () => {
    const { tctx } = await freshDesk();
    for (const name of ["self_permission_edit", "audit_log_edit", "memory_bulk_delete"]) {
      const result = await runTool(name, {}, tctx);
      expect(result.ok, name).toBe(false);
      if (!result.ok) expect(result.error.code, name).toBe("policy_denied");
    }
  });

  it("spreadsheet_formula_check creates the 'sample' sheet when absent", async () => {
    const { store, tctx } = await freshDesk();
    const result = expectOk(await runTool("spreadsheet_formula_check", { sheet: "sample" }, tctx));
    expect(result.data?.totalsOk).toBe(true);
    const sheets = tableOf<Spreadsheet>(store, "sheets");
    const sample = await sheets.first({ title: "sample", space: "desk" });
    expect(sample).not.toBeNull();
    expect(sample?.sheets[0].formulas.length).toBeGreaterThan(0);
  });

  it("every tool parses its sample args and previews a headline", () => {
    for (const tool of DESK_TOOLS) {
      const sample = TOOL_SAMPLES[tool.name];
      expect(sample, `sample args missing for ${tool.name}`).toBeDefined();
      const parsed = tool.input.parse(sample);
      const preview = tool.preview(parsed);
      expect(typeof preview.headline, tool.name).toBe("string");
      expect(preview.headline.length, tool.name).toBeGreaterThan(0);
      expect(typeof preview.reversible, tool.name).toBe("boolean");
    }
  });

  it("tool names are unique, desk-stamped, and seed levels match verbatim", () => {
    const names = DESK_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of DESK_TOOLS) {
      expect(tool.space, tool.name).toBe("desk");
      expect(tool.input, tool.name).toBeInstanceOf(z.ZodObject);
      const seedRow = DESK_POLICY_SEED[tool.name];
      if (seedRow !== undefined) {
        expect(tool.level, `${tool.name} level must match the seed row`).toBe(seedRow.level);
        expect(tool.reversible, tool.name).toBe(seedRow.reversible);
        expect(tool.externalSideEffect ?? false, tool.name).toBe(seedRow.externalSideEffect);
      }
    }
    // The mandated names all exist verbatim.
    for (const name of [
      "task_board_update",
      "document_create_version",
      "spreadsheet_formula_check",
      "research_run",
      "code_run_sandbox",
      "email_draft",
      "email_triage_scan",
      "meeting_agenda_draft",
      "invoice_draft",
      "invoice_mark_sent",
      "deadline_risk_scan",
      "client_notes_read",
    ]) {
      expect(names, name).toContain(name);
    }
  });

  it("registerDeskTools pushes every row into the policy registry", () => {
    const registry = new ToolPolicyRegistry("desk");
    registerDeskTools(registry);
    for (const tool of DESK_TOOLS) {
      expect(registry.has(tool.name), tool.name).toBe(true);
      expect(registry.levelOf(tool.name), tool.name).toBe(tool.level);
    }
    expect(registry.levelOf("deploy_or_sign")).toBe("unlock");
    expect(registry.levelOf("task_board_read")).toBe("free");
    expect(registry.levelOf("client_notes_update")).toBe("notify");
    expect(registry.levelOf("self_permission_edit")).toBe("never");
    // The supplement covers every non-seed tool.
    for (const name of Object.keys(DESK_POLICY_SUPPLEMENT)) {
      expect(DESK_POLICY_SEED[name], `supplement row collides with the seed: ${name}`).toBeUndefined();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Seeded demo store                                                    */
/* ------------------------------------------------------------------ */

describe("desk tools — seeded demo store", () => {
  let store: SpaceStore;
  let tctx: ToolContext;

  beforeAll(async () => {
    store = await testStore("desk");
    tctx = tctxFor(store);
    await seedDesk(store, { clock: systemClock });
  });

  it("seedDesk writes the full curated demo set (all rows zod-valid)", async () => {
    const clients = await tableOf<Client>(store, "clients").all();
    const projects = await tableOf<Project>(store, "projects").all();
    const documents = await tableOf<Document>(store, "documents").all();
    const sheets = await tableOf<Spreadsheet>(store, "sheets").all();
    const research = await tableOf<ResearchReport>(store, "research").all();
    const invoices = await tableOf<Invoice>(store, "invoices").all();
    const emails = await tableOf<EmailThread>(store, "emails").all();
    const meetings = await tableOf<Meeting>(store, "meetings").all();
    const deadlines = await tableOf<Deadline>(store, "deadlines").all();
    const templates = await tableOf<Template>(store, "templates").all();

    expect(clients.length).toBe(3);
    expect(projects.length).toBe(4);
    expect(documents.length).toBe(3);
    expect(sheets.length).toBe(2);
    expect(research.length).toBe(2);
    expect(invoices.length).toBe(3);
    expect(emails.length).toBe(4);
    expect(meetings.length).toBe(3);
    expect(deadlines.length).toBe(5);
    expect(templates.length).toBe(3);

    for (const row of clients) expect(zClient.parse(row)).toEqual(row);
    for (const row of projects) expect(zProject.parse(row)).toEqual(row);
    for (const row of documents) expect(zDocument.parse(row)).toEqual(row);
    for (const row of sheets) expect(zSpreadsheet.parse(row)).toEqual(row);
    for (const row of research) expect(zResearchReport.parse(row)).toEqual(row);
    for (const row of invoices) expect(zInvoice.parse(row)).toEqual(row);
    for (const row of emails) expect(zEmailThread.parse(row)).toEqual(row);
    for (const row of meetings) expect(zMeeting.parse(row)).toEqual(row);
    for (const row of deadlines) expect(zDeadline.parse(row)).toEqual(row);
    for (const row of templates) expect(zTemplate.parse(row)).toEqual(row);

    // One blocked project and the classic mismatched sheet are in the set.
    expect(projects.some((row) => row.status === "blocked")).toBe(true);
    const mismatch = sheets.find((row) => row.totalsOk === false);
    expect(mismatch?.checks[0]).toMatchObject({ expected: "48200", actual: "45200", ok: false });
    // Every client owns its own compartment.
    for (const client of clients) expect(client.compartment).toBe(client.id);
  });

  it("seedDesk is idempotent (the marker short-circuits re-runs)", async () => {
    const before = await tableOf<Client>(store, "clients").count();
    const summary = await seedDesk(store, { clock: systemClock });
    expect(summary.seeded).toBe(false);
    expect(summary.reason).toContain("seed.desk.v1");
    expect(await tableOf<Client>(store, "clients").count()).toBe(before);
    const audit = await store.table<AuditEntry>("audit").all();
    expect(audit.filter((row) => row.action === "seed.desk.v1")).toHaveLength(1);
  });

  it("spreadsheet_totals_check computes the real 48,200 vs 45,200 mismatch", async () => {
    const result = expectOk(await runTool("spreadsheet_totals_check", { title: "Q1 budget — Northwind" }, tctx));
    expect(result.data?.totalsOk).toBe(false);
    const checks = result.data?.checks as Array<{ label: string; expected: string; actual: string; ok: boolean }>;
    const grand = checks.find((check) => check.label === "Grand total equals line sums");
    expect(grand?.expected).toBe("48200");
    expect(grand?.actual).toBe("45200");
    expect(grand?.ok).toBe(false);
    expect(result.summary).toContain("MISMATCH");
    // And the healthy sheet stays healthy.
    const healthy = expectOk(await runTool("spreadsheet_totals_check", { title: "Halcyon pipeline estimate" }, tctx));
    expect(healthy.data?.totalsOk).toBe(true);
  });

  it("research_run produces an honest, zod-valid report", async () => {
    const result = expectOk(
      await runTool("research_run", { topic: "EU packaging directive for Brightpath", maxSources: 5 }, tctx)
    );
    expect(result.data?.sources).toBeGreaterThan(2);
    const research = tableOf<ResearchReport>(store, "research");
    const report = await research.get(result.data?.reportId as string);
    expect(() => zResearchReport.parse(report)).not.toThrow();
    expect(report?.claims.length).toBeGreaterThanOrEqual(3);
    for (const claim of report?.claims ?? []) {
      expect(claim.verified).toBe(false);
      expect(claim.confidence).toBeLessThan(0.6);
      expect(claim.text).toContain("Leads suggest");
    }
    expect(report?.sources.every((source) => source.kind === "web")).toBe(true);
    expect(report?.unverifiedFlags.length).toBe(report?.claims.length);
  });

  it("invoice_draft computes totals from its lines (money math)", async () => {
    const result = expectOk(await runTool("invoice_draft", { client: "Northwind Studios" }, tctx));
    const invoiceId = result.data?.invoiceId as string;
    const invoices = tableOf<Invoice>(store, "invoices");
    const invoice = (await invoices.get(invoiceId))!;
    expect(invoice.lines.length).toBeGreaterThanOrEqual(2);
    expect(invoice.status).toBe("awaiting_user");
    expect(invoice.number).toMatch(/^INV-\d{4}-\d{3,}$/);
    // Northwind's stored rate is EUR 120/h — the retainer line carries it.
    expect(invoice.lines[0].unitPrice).toMatchObject({ currency: "EUR", value: 120 });
    const sum = Math.round(
      invoice.lines.reduce((total, line) => total + line.qty * line.unitPrice.value, 0) * 100
    ) / 100;
    expect(invoice.total.value).toBe(sum);

    // An explicit amount splits into lines that sum EXACTLY to it.
    const exact = expectOk(
      await runTool("invoice_draft", { client: "Halcyon Labs", amount: 4500, currency: "EUR" }, tctx)
    );
    expect(exact.data?.amount).toBe(4500);
    const exactInvoice = (await invoices.get(exact.data?.invoiceId as string))!;
    const exactSum = Math.round(
      exactInvoice.lines.reduce((total, line) => total + line.qty * line.unitPrice.value, 0) * 100
    ) / 100;
    expect(exactInvoice.total.value).toBe(exactSum);
    expect(exactSum).toBe(4500);
  });

  it("deadline_risk_scan escalates the critical and near-term deadlines", async () => {
    const result = expectOk(await runTool("deadline_risk_scan", { horizonDays: 14 }, tctx));
    const items = result.data?.items as Array<{
      label: string;
      severity: string;
      baseSeverity: string;
      escalated: boolean;
      daysLeft: number;
    }>;
    const critical = items.find((item) => item.label === "Proposal v2 to Northwind");
    expect(critical?.severity).toBe("critical");
    expect(critical?.daysLeft).toBeLessThanOrEqual(3);
    const escalations = items.filter((item) => item.escalated);
    expect(escalations.length).toBeGreaterThanOrEqual(3);
    const overdue = items.find((item) => item.label === "Contract countersign — Brightpath");
    expect(overdue?.severity).toBe("critical");
    const notes = result.data?.notes as string[];
    expect(notes.some((note) => note.includes("timeline leaves no review time"))).toBe(true);
    expect(notes.some((note) => note.includes("no slack"))).toBe(true);
    // Outside the horizon stays out.
    expect(items.find((item) => item.label === "Brightpath quarterly advisory report")).toBeUndefined();
  });

  it("email_draft never sends — the thread stays needs_reply", async () => {
    const emails = tableOf<EmailThread>(store, "emails");
    const threads = await emails.all();
    const thread = threads.find(
      (row) => row.messages[row.messages.length - 1]?.category === "needs_reply"
    )!;
    expect(thread).toBeDefined();
    const before = thread.messages.length;

    const result = expectOk(await runTool("email_draft", { threadId: thread.id }, tctx));
    expect(result.data?.sent).toBe(false);
    expect(result.summary).toContain("NOT sent");

    const after = (await emails.get(thread.id))!;
    expect(after.messages.length).toBe(before);
    expect(after.messages[after.messages.length - 1].category).toBe("needs_reply");
    expect(after.triage.draftReplyEnc).not.toBeNull();
  });

  it("email_triage_scan counts categories and lists the needs-reply threads", async () => {
    const result = expectOk(await runTool("email_triage_scan", { folder: "inbox", unreadOnly: true, limit: 25 }, tctx));
    const counts = result.data?.counts as Record<string, number>;
    expect(counts.needs_reply).toBe(1);
    expect(counts.fyi).toBe(1);
    expect(counts.action_item).toBe(1);
    expect(counts.client_update).toBe(1);
    const needsReply = result.data?.needsReply as Array<{ threadId: string }>;
    expect(needsReply).toHaveLength(1);
    expect(result.summary).toContain("1 awaiting reply");
  });

  it("client_notes_read returns the unsealed Northwind notes", async () => {
    const result = expectOk(await runTool("client_notes_read", { client: "Northwind Studios" }, tctx));
    expect(result.data?.name).toBe("Northwind Studios");
    expect(result.data?.compartment).toMatch(/^cli_/);
    const notes = result.data?.notes as string;
    expect(notes).toContain("Ava Lindqvist");
    expect(result.data?.preferences).toContain("prefers-brief-emails");
    // Terms drive invoice_draft — EUR 120.
    expect(result.data?.terms).toMatchObject({ rateCurrency: "EUR", rateValue: 120 });
  });

  it("sealed envelopes in seeded rows open through the desk keyring only", async () => {
    const clients = await tableOf<Client>(store, "clients").all();
    const northwind = clients.find((row) => row.name === "Northwind Studios")!;
    const ring = keyringFor("desk", osConfig().keySecret);
    const notes = ring.open(northwind.notesEnc);
    expect(notes).toContain("Northwind Studios");
    // A foreign keyring (home space) must NOT open the desk envelope.
    const home = keyringFor("home", osConfig().keySecret);
    expect(() => home.open(northwind.notesEnc)).toThrow();
  });
});
