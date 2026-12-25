"use client";

/* ============================================================================
   SELFIMPULSE — OS data bridge
   ----------------------------------------------------------------------------
   The refit UI expects a company catalog from a Next server. In the desktop
   app the real source is the main process over window.selfimpulse. This
   module maps only the domains the backend actually owns onto the UI's boot
   shapes, and leaves the rest empty (the modules show their empty states):

     sessions  ← tasks (the workspace's real conversations)
     providers ← settings.providers (the configured model providers)
     skills    ← listSkills()
     memory    ← listMemories()
     audit     ← auditEvents() (the signed runtime ledger)
     drive     ← backend.workFiles() (only while a work account is signed in)

   No seeded data is invented here: a domain with no backend source simply
   stays empty.
   ========================================================================= */

import type {
  AgentSystemsStatus,
  BackendCredits,
  BackendWorkFile,
  CompanyDepartmentView,
  CompanyPositionView,
} from "@shared/types";
import type { AuditEventView } from "@shared/audit";
import { summarizeToolArgs } from "@/lib/tool-call-facts";
import type {
  AgentStatus,
  AuditSeverity,
  ChangeRequestStatus,
  ConnectorCategory,
  Department,
  DepartmentId,
  KpiStat,
  OsAgent,
  OsAuditEvent,
  OsChangeRequest,
  OsConnector,
  OsDriveFolder,
  OsDriveNode,
  OsMemoryDoc,
  OsMessage,
  OsModel,
  OsProvider,
  OsSessionDetail,
  OsSessionSummary,
  OsSkill,
  OsTrigger,
  OsTurn,
  SessionStatus,
} from "@/lib/types/selfimpulse";

type Bridge = NonNullable<typeof window.selfimpulse>;
type TaskSummary = Awaited<ReturnType<Bridge["listTasks"]>>[number];
type Task = Awaited<ReturnType<Bridge["getTask"]>> extends infer T
  ? NonNullable<T>
  : never;

const EMPTY_USAGE = { inputTokens: 0, outputTokens: 0, cost: 0 } as const;

function bridge(): Bridge | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

/* ——— task status → session status ——— */

function sessionStatus(status: TaskSummary["status"]): SessionStatus {
  switch (status) {
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    /* stopped, by you or by a restart: it waits for nobody */
    case "paused":
      return "sleeping";
    case "done":
      return "done";
    case "error":
      return "error";
    default:
      return "queued";
  }
}

/* ——— one task row → one session summary row ——— */

/** the task fields a session row reads (TaskSummary and Task both satisfy it) */
type TaskLike = Pick<
  TaskSummary,
  "id" | "title" | "objective" | "status" | "createdAt" | "updatedAt" | "pinned" | "labels" | "agentId"
>;

export function taskToSessionSummary(task: TaskLike): OsSessionSummary {
  return {
    id: task.id,
    /* the agent the person picked; only a task with none is the default's */
    agentId: task.agentId?.trim() || "agent-local",
    title: task.title,
    status: sessionStatus(task.status),
    source: "web",
    spaceId: null,
    labels: (task.labels ?? []).map((name) => ({ name, colorToken: "ring" })),
    startedAt: task.createdAt,
    updatedAt: task.updatedAt,
    turns: 0,
    usage: { ...EMPTY_USAGE },
    changeRequestId: null,
    computerId: null,
    starred: task.pinned ?? false,
    preview: task.objective,
  };
}

/* ——— the backend message log → the UI's turn log ——— */

/** how a call really went; one with no step on record is over, not running */
function callStatus(step: Task["steps"][number]["status"] | undefined): "error" | "running" | "done" {
  if (step === undefined || step === "ok") return "done";
  return step === "error" ? "error" : "running";
}

function messageToTurn(
  message: Task["messages"][number],
  agentId: string,
  results: ReadonlyMap<string, string>,
  steps: ReadonlyMap<string, Task["steps"][number]>,
): OsTurn | null {
  if (message.hidden) return null;
  const role =
    message.role === "assistant"
      ? ("agent" as const)
      : message.role === "user"
        ? ("user" as const)
        : ("system" as const);
  const toolCalls = (message.toolCalls ?? []).map((call) => ({
    id: call.id,
    tool: call.name,
    input: summarizeToolArgs(call.name, call.arguments),
    output: results.get(call.id) ?? steps.get(call.id)?.output ?? "",
    status: callStatus(steps.get(call.id)?.status),
  }));
  return {
    ...(message.error && message.content.trim() ? { error: message.content.trim() } : {}),
    id: message.id,
    role,
    ...(role === "agent" ? { agentId } : {}),
    content: message.content,
    ...(message.thinking ? { thinking: message.thinking } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    startedAt: message.createdAt,
    durationMs: 0,
  };
}

/* ——— one full task → one session detail (what the session module renders) — */

export function taskToSessionDetail(task: Task): OsSessionDetail {
  const summary = taskToSessionSummary(task);
  /* what a tool gave back belongs inside the call that asked for it. Listed as
     a turn of its own it reads as raw file text in the middle of the chat. */
  const results = new Map(
    task.messages.filter((m) => m.role === "tool" && m.toolCallId).map((m) => [m.toolCallId!, m.content]),
  );
  const steps = new Map(
    (task.steps ?? []).filter((s) => s.callId).map((s) => [s.callId!, s]),
  );
  const turns = task.messages
    .filter((m) => m.role !== "tool")
    .map((m) => messageToTurn(m, summary.agentId, results, steps))
    .filter((t): t is OsTurn => t !== null);
  if (task.proof) {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]!.role === "agent") {
        turns[i] = { ...turns[i]!, proof: task.proof };
        break;
      }
    }
  }
  return {
    ...summary,
    turns,
    ...(task.error?.trim() ? { error: task.error.trim() } : {}),
    usage: {
      inputTokens: task.usage?.input ?? 0,
      outputTokens: task.usage?.output ?? 0,
      cost: 0,
    },
  };
}

/** Read one task back as a session, or null when it no longer exists. */
export async function loadTaskSession(
  taskId: string,
): Promise<OsSessionDetail | null> {
  const api = bridge();
  if (!api?.getTask) return null;
  const task = await api.getTask(taskId);
  return task ? taskToSessionDetail(task) : null;
}

/* ——— the domains the backend can answer at boot ——— */

/** Local inference servers (Ollama, LM Studio, vLLM) need no API key. */
function isLocalProviderBaseUrl(baseUrl?: string): boolean {
  const raw = baseUrl?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "host.docker.internal" ||
    host === "gateway.docker.internal" ||
    host.endsWith(".local") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

function toProvider(p: {
  id: string;
  name: string;
  kind: string;
  baseUrl?: string;
  models: string[];
  enabled: boolean;
  hasKey: boolean;
}): OsProvider {
  /* a compatible provider on a local endpoint is usable without a key;
     hosted providers still need one */
  const keylessLocal = p.kind === "compatible" && isLocalProviderBaseUrl(p.baseUrl);
  return {
    id: p.id,
    name: p.name,
    slug: p.id,
    status: p.enabled && (p.hasKey || keylessLocal) ? "connected" : "disconnected",
    authKind: "api_key",
    hasCredential: p.hasKey,
    defaultBaseUrl: p.baseUrl ?? "",
    modelsCount: p.models.length,
    spendMonth: 0,
    latencyMs: 0,
    uptime: 0,
    docsUrl: "",
    glyph: (p.name.trim()[0] ?? "P").toUpperCase(),
    category:
      p.kind === "anthropic" || p.kind === "openai" ? "major" : "specialized",
  };
}

/* ——— models ← the model ids each provider declares in settings ———
   The backend stores only ids (no pricing/context metadata), so the honest
   mapping keeps those values at zero and says why in `notes`; the Models
   section shows the declared ids and never invents numbers. */

function toModel(providerId: string, name: string): OsModel {
  return {
    id: `${providerId}:${name}`,
    name,
    providerId,
    contextWindow: 0,
    maxOutputTokens: 0,
    pricing: { input: 0, output: 0 },
    speedTokensPerSec: 0,
    capabilities: [],
    tier: "balanced",
    releasedAt: new Date(0).toISOString(),
    notes: "Declared in Settings → Providers; the provider reports no further metadata.",
  };
}

export function toSkill(s: {
  id: string;
  name: string;
  description: string;
  source: string;
  files: number;
  updatedAt?: string;
}): OsSkill {
  return {
    id: s.id,
    slug: s.id,
    name: s.name,
    version: "local",
    description: s.description,
    author: "workspace",
    installs: 0,
    yaml: "",
    commands: [],
    installedOn: [],
    tools: [],
    updatedAt: s.updatedAt ?? new Date(0).toISOString(),
    official: s.source === "bundled",
  };
}

export function toMemory(note: {
  id: string;
  text: string;
  createdAt: string;
}): OsMemoryDoc {
  return {
    id: note.id,
    title: note.text.split("\n")[0]?.slice(0, 64) || "Memory",
    kind: "note",
    tags: [],
    updatedAt: note.createdAt,
    content: note.text,
    pinned: false,
    authorId: "agent-local",
    words: note.text.trim().split(/\s+/).length,
  };
}

/* ——— connectors ← the live toolkit registry ——— */

const CONNECTOR_CATEGORIES: readonly ConnectorCategory[] = [
  "communication",
  "productivity",
  "developer",
  "data",
  "crm",
  "finance",
];

function toConnector(
  toolkit: Awaited<ReturnType<Bridge["connectorsState"]>>["toolkits"][number],
): OsConnector {
  const category =
    CONNECTOR_CATEGORIES.find((c) =>
      toolkit.categories?.some((k) => k.toLowerCase().includes(c)),
    ) ?? "productivity";
  const status =
    toolkit.connectionStatus === "connected"
      ? ("connected" as const)
      : toolkit.connectionStatus === "error"
        ? ("error" as const)
        : toolkit.enabled
          ? ("available" as const)
          : ("disconnected" as const);
  return {
    id: toolkit.slug,
    name: toolkit.name,
    slug: toolkit.slug,
    category,
    status,
    glyph: (toolkit.name.trim()[0] ?? "C").toUpperCase(),
    accentIndex: 0,
    description: toolkit.description,
    events: [],
    scopes: [],
    connectedAt: null,
    lastSyncAt: null,
    eventsPerMonth: 0,
    usedByAgents: [],
    vaulted: toolkit.connected,
  };
}

/* ——— inbox ← the signed-in work account's mail (empty until sign-in) ——— */

function safeIso(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

function toMessage(mail: {
  id: string;
  subject: string;
  from?: string;
  received?: string;
}): OsMessage {
  const epoch = new Date(0).toISOString();
  return {
    id: mail.id,
    threadId: mail.id,
    fromId: mail.from ?? "unknown",
    channel: "email",
    subject: mail.subject,
    body: "",
    at: safeIso(mail.received, epoch),
    unread: false,
    starred: false,
    labels: [],
    replies: [],
    sessionId: null,
  };
}

/* ——— drive ← the signed-in work account's shared files (empty until sign-in) ———
   The backend lists files, not folders: one honest root carries every file it
   reports, and nothing is invented for the ones it does not. */

function toDrive(
  files: BackendWorkFile[],
): { driveRoots: OsDriveNode[]; driveFolders: OsDriveFolder[] } {
  if (files.length === 0) return { driveRoots: [], driveFolders: [] };
  const epoch = new Date(0).toISOString();
  const rootId = "work-files";
  const children: OsDriveNode[] = files.map((file) => ({
    id: `work-file-${file.id}`,
    name: file.name,
    kind: "file",
    ...(file.size != null ? { sizeBytes: file.size } : {}),
    ...(file.modified ? { updatedAt: safeIso(file.modified, epoch) } : {}),
  }));
  const root: OsDriveNode = {
    id: rootId,
    name: "Work files",
    kind: "folder",
    children,
  };
  const folder: OsDriveFolder = {
    id: rootId,
    name: "Work files",
    description: "Files reported by the signed-in work account.",
    icon: "folder",
    nodeCount: children.length,
    updatedAt: children
      .map((c) => c.updatedAt ?? epoch)
      .sort((a, b) => b.localeCompare(a))[0] ?? epoch,
  };
  return { driveRoots: [root], driveFolders: [folder] };
}

/* ——— audit ← the signed runtime ledger ———
   The ledger records an outcome, not a severity: error maps to warning,
   a refused or redacted action to notice, everything else to info. */

function auditSeverity(outcome: AuditEventView["outcome"]): AuditSeverity {
  switch (outcome) {
    case "error":
      return "warning";
    case "denied":
    case "blocked":
    case "redacted":
      return "notice";
    default:
      return "info";
  }
}

function toAuditEvent(event: AuditEventView): OsAuditEvent {
  const meta: Record<string, string | number | boolean> = {};
  if (event.role) meta.role = event.role;
  /* sessions are tasks in this workspace, so the ledger's taskId is the
     session the Activity feed can open */
  if (event.taskId) meta.sessionId = event.taskId;
  return {
    id: `audit-${event.sequence}`,
    at: event.ts,
    /* the ledger's actor field only says captain/system; the actor id is
       the one real signal for a human action ("human:local") */
    actorKind:
      event.actor === "system" || event.actorId === "system"
        ? "system"
        : event.actorId.startsWith("human")
          ? "human"
          : "agent",
    actorId: event.actorId,
    action: event.action,
    target: event.target ?? "",
    severity: auditSeverity(event.outcome),
    detail: event.detail ?? "",
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
  };
}

/* ——— review ← Rook's real change-request queue ———
   The kernel returns its own ChangeRequest record; only fields it actually
   carries are used. File diffs are not in the list payload, so each changed
   file is listed with zero-count hunks rather than invented line counts. */

interface RookChangeRequest {
  id: string;
  title: string;
  description: string;
  targetBranch: string;
  changedFiles: string[];
  diffSummary: string;
  status: "draft" | "pending_review" | "approved" | "rejected" | "applied";
  createdAt: number;
  updatedAt: number;
}

function toChangeRequest(cr: RookChangeRequest, index: number): OsChangeRequest {
  const status: ChangeRequestStatus =
    cr.status === "approved"
      ? "approved"
      : cr.status === "applied"
        ? "merged"
        : cr.status === "rejected"
          ? "changes_requested"
          : "open";
  const at = (ms: number) =>
    Number.isFinite(ms) ? new Date(ms).toISOString() : new Date(0).toISOString();
  return {
    id: cr.id,
    number: index + 1,
    title: cr.title,
    agentId: "agent-local",
    branch: cr.targetBranch,
    status,
    summary: cr.description || cr.diffSummary,
    files: cr.changedFiles.map((path) => ({
      path,
      status: "modified" as const,
      additions: 0,
      deletions: 0,
      hunks: [],
    })),
    additions: 0,
    deletions: 0,
    createdAt: at(cr.createdAt),
    updatedAt: at(cr.updatedAt),
    comments: [],
    checks: [],
    reviewerId: "",
  };
}

/* ——— triggers ← the real scheduler records ——— */

function toTrigger(
  schedule: Awaited<ReturnType<Bridge["listSchedules"]>>[number],
): OsTrigger {
  const lastRun = schedule.lastRunAt ?? null;
  return {
    id: schedule.id,
    name: schedule.title,
    kind: "schedule",
    agentId: "agent-local",
    pattern: schedule.cron,
    patternLabel: `Cron ${schedule.cron}`,
    enabled: schedule.enabled,
    filter: "",
    lastFiredAt: lastRun,
    nextFireAt: null,
    firesPerWeek: 0,
    recentRuns:
      schedule.lastTaskId && lastRun
        ? [{ at: lastRun, ok: true, sessionId: schedule.lastTaskId }]
        : [],
  };
}

/* ——— analytics ← the real usage ledger ——— */

function formatCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

function toKpis(usage: Awaited<ReturnType<Bridge["getUsageSummary"]>>): KpiStat[] {
  const spark = usage.days.map((d) => d.total);
  const card = (id: string, label: string, value: number): KpiStat => ({
    id,
    label,
    value: formatCount(value),
    delta: 0,
    spark,
    intent: "flat",
  });
  return [
    card("kpi-tokens-in", "Input tokens", usage.totals.input),
    card("kpi-tokens-out", "Output tokens", usage.totals.output),
    card("kpi-tokens-total", "Tokens used", usage.totals.total),
    card("kpi-calls", "Model calls", usage.totals.calls),
  ];
}

export interface OsBackendDomains {
  sessions: OsSessionSummary[];
  providers: OsProvider[];
  models: OsModel[];
  defaultProviderId: string | null;
  defaultModel: string | null;
  skills: OsSkill[];
  memoryDocs: OsMemoryDoc[];
  connectors: OsConnector[];
  triggers: OsTrigger[];
  kpis: KpiStat[];
  securityPosture: Awaited<ReturnType<Bridge["getSecurityPosture"]>>;
  messages: OsMessage[];
  changeRequests: OsChangeRequest[];
  credits: BackendCredits;
  auditEvents: OsAuditEvent[];
  driveRoots: OsDriveNode[];
  driveFolders: OsDriveFolder[];
  /** live coworkers reported by the agent-systems registry */
  agents: OsAgent[];
  /** company-charter departments with their roster headcount */
  departments: Department[];
}

/* ——— teammate registry snapshot → boot agent row ——— */

function teammateToBootAgent(
  row: AgentSystemsStatus["teammates"][number],
): OsAgent {
  const name = row.name?.trim() || row.id;
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || row.id;
  const status: AgentStatus =
    row.status === "working"
      ? "working"
      : row.status === "paused"
        ? "sleeping"
        : "active";
  return {
    id: row.id,
    name,
    slug,
    title: row.job || "Coworker",
    role: row.job || "Coworker",
    department: "unassigned" as DepartmentId,
    status,
    description: row.job ?? "",
    bio: row.job ?? "",
    prompt: "",
    modelId: "default",
    temperature: 0.4,
    permissions: [],
    skills: [],
    tools: [],
    commands: [],
    connectors: [],
    accentIndex: 0,
    glyph: name.slice(0, 1).toUpperCase() || "A",
    stats: {
      sessionsCompleted: 0,
      successRate: 0,
      totalTokens: 0,
      totalCost: 0,
      avgTurnsPerSession: 0,
      avgSessionMinutes: 0,
      lastActiveAt: new Date(0).toISOString(),
    },
    createdAt: new Date(0).toISOString(),
    isPrimary: Boolean(row.isPrimary),
    budgetPerSession: 0,
  };
}

/* ——— company charter → boot departments ——— */

function companyDepartments(
  departments: readonly CompanyDepartmentView[],
  roster: readonly CompanyPositionView[],
): Department[] {
  const headcount = new Map<string, number>();
  for (const position of roster) {
    headcount.set(
      position.departmentId,
      (headcount.get(position.departmentId) ?? 0) + 1,
    );
  }
  return departments.map((department) => ({
    id: department.id as DepartmentId,
    name: department.name,
    description: department.mandate,
    colorToken: "ring",
    leadAgentId: department.ledBy,
    headcountAgents: headcount.get(department.id) ?? 0,
    headcountHumans: 0,
  }));
}

/** The boot domains a module can ask about (the boot store's gate keys). */
export type BackendDomainKey =
  | "sessions"
  | "agents"
  | "providers"
  | "skills"
  | "memory"
  | "connectors"
  | "triggers"
  | "analytics"
  | "security"
  | "inbox"
  | "review"
  | "credits"
  | "audit"
  | "drive";

/** A boot read: the domains that answered, plus the ones that rejected and
    why. A domain missing from `domainErrors` either answered or has no
    backend source; a domain present there has UNKNOWN values, not empty
    ones, so modules must say so instead of rendering a zero/empty state. */
export interface BackendDomainsResult extends Partial<OsBackendDomains> {
  domainErrors?: Partial<Record<BackendDomainKey, string>>;
}

/** The honest one-line reason for a rejected bridge read. */
function rejectionReason(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "the backend did not answer";
}

/* ——— targeted refreshes after an action the backend persisted ———
   The boot store caches its first hydration; a module that has just written
   through the bridge re-reads only the domain it touched and folds it back. */

/** Re-read the connector registry (after connect / disconnect / save).
    Null when this build exposes no connector state API. */
export async function refreshConnectors(): Promise<OsConnector[] | null> {
  const api = bridge();
  if (!api?.connectorsState) return null;
  const state = await api.connectorsState(true);
  return state.toolkits.map(toConnector);
}

/** Re-read Rook's change-request queue (after a review decision or apply).
    Null when this build exposes no Rook queue API. */
export async function refreshChangeRequests(): Promise<OsChangeRequest[] | null> {
  const api = bridge() as
    | (Bridge & { rookListChangeRequests?: () => Promise<unknown[]> })
    | undefined;
  if (!api?.rookListChangeRequests) return null;
  const list = await api.rookListChangeRequests();
  return (list as RookChangeRequest[]).map(toChangeRequest);
}

/**
 * Load every domain the desktop backend owns. Each domain fails soft: a
 * bridge method that is missing or throws leaves that domain empty rather
 * than taking the shell down. A rejected read is reported in `domainErrors`
 * so a module can show an error/retry state instead of claiming the domain
 * is empty.
 */
export async function loadBackendDomains(): Promise<BackendDomainsResult> {
  const api = bridge();
  if (!api) return {};

  const api2 = api as Bridge & {
    backend?: {
      credits?: () => Promise<BackendCredits>;
      workStatus?: () => Promise<{ connected: boolean }>;
      workMail?: () => Promise<{ id: string; subject: string; from?: string; received?: string }[]>;
      workFiles?: () => Promise<BackendWorkFile[]>;
    };
    rookListChangeRequests?: () => Promise<unknown[]>;
  };

  const domainErrors: Partial<Record<BackendDomainKey, string>> = {};

  /* The mail and file handlers error loudly when no work account is signed
     in, so ask first and keep the launch log quiet on a local-only profile.
     A signed-in account whose read rejects is an error, not an empty inbox. */
  const work = await (async (): Promise<{
    mail: { id: string; subject: string; from?: string; received?: string }[];
    files: BackendWorkFile[];
    mailKnown: boolean;
    filesKnown: boolean;
  }> => {
    try {
      const state = await api2.backend?.workStatus?.();
      if (!state?.connected) {
        return { mail: [], files: [], mailKnown: true, filesKnown: true };
      }
      const [mail, files] = await Promise.allSettled([
        api2.backend?.workMail?.() ?? Promise.resolve([]),
        api2.backend?.workFiles?.() ?? Promise.resolve([]),
      ]);
      if (mail.status === "rejected") {
        domainErrors.inbox = rejectionReason(mail.reason);
      }
      if (files.status === "rejected") {
        domainErrors.drive = rejectionReason(files.reason);
      }
      return {
        mail: mail.status === "fulfilled" ? (mail.value ?? []) : [],
        files: files.status === "fulfilled" ? (files.value ?? []) : [],
        mailKnown: mail.status === "fulfilled",
        filesKnown: files.status === "fulfilled",
      };
    } catch (err) {
      /* the work-account status itself did not answer: both work-backed
         domains are unknown, not empty */
      domainErrors.inbox = rejectionReason(err);
      domainErrors.drive = rejectionReason(err);
      return { mail: [], files: [], mailKnown: false, filesKnown: false };
    }
  })();

  const [tasks, settings, skills, memories, connectorState, schedules, usage, posture, , changeRequests, credits, audit, agentSystems, companyDepts, companyRoster] =
    await Promise.allSettled([
      api.listTasks?.() ?? Promise.resolve([]),
      api.getSettings?.() ?? Promise.resolve(null),
      api.listSkills?.() ?? Promise.resolve([]),
      api.listMemories?.() ?? Promise.resolve([]),
      api.connectorsState?.() ?? Promise.resolve(null),
      api.listSchedules?.() ?? Promise.resolve([]),
      api.getUsageSummary?.() ?? Promise.resolve(null),
      api.getSecurityPosture?.() ?? Promise.resolve(null),
      Promise.resolve(work.mail),
      api2.rookListChangeRequests?.() ?? Promise.resolve([]),
      api2.backend?.credits?.() ?? Promise.resolve(null),
      api.auditEvents?.() ?? Promise.resolve([]),
      api.agentSystems?.status?.() ?? Promise.resolve(null),
      api.agentSystems?.company?.departments?.() ?? Promise.resolve([]),
      api.agentSystems?.company?.roster?.() ?? Promise.resolve([]),
    ]);

  const patch: BackendDomainsResult = {};

  /* Settle one domain: a rejection is recorded (the domain is UNKNOWN) and
     the patch keeps no value for it; a fulfilled read returns its value. */
  const settle = <T,>(
    result: PromiseSettledResult<T> | undefined,
    key: BackendDomainKey,
  ): T | null => {
    if (!result) return null;
    if (result.status === "rejected") {
      domainErrors[key] = rejectionReason(result.reason);
      return null;
    }
    return result.value;
  };

  const taskList = settle(tasks, "sessions");
  if (taskList) patch.sessions = taskList.map(taskToSessionSummary);

  const settingsView = settle(settings, "providers");
  if (settingsView) {
    patch.providers = settingsView.providers.map(toProvider);
    patch.models = settingsView.providers.flatMap((p) =>
      p.models.map((m) => toModel(p.id, m)),
    );
    patch.defaultProviderId = settingsView.defaultProviderId ?? null;
    patch.defaultModel = settingsView.defaultModel ?? null;
  }

  const skillList = settle(skills, "skills");
  if (skillList) patch.skills = skillList.map(toSkill);

  const memoryList = settle(memories, "memory");
  if (memoryList) patch.memoryDocs = memoryList.map(toMemory);

  const connectorList = settle(connectorState, "connectors");
  if (connectorList) patch.connectors = connectorList.toolkits.map(toConnector);

  const scheduleList = settle(schedules, "triggers");
  if (scheduleList) patch.triggers = scheduleList.map(toTrigger);

  const usageSummary = settle(usage, "analytics");
  if (usageSummary) patch.kpis = toKpis(usageSummary);

  const postureView = settle(posture, "security");
  if (postureView) patch.securityPosture = postureView;

  if (work.mailKnown) patch.messages = work.mail.map(toMessage);

  const changeRequestList = settle(changeRequests, "review");
  if (changeRequestList) {
    patch.changeRequests = (changeRequestList as RookChangeRequest[]).map(
      toChangeRequest,
    );
  }

  const creditsValue = settle(credits, "credits");
  if (creditsValue) patch.credits = creditsValue;

  const auditList = settle(audit, "audit");
  if (auditList) patch.auditEvents = (auditList as AuditEventView[]).map(toAuditEvent);

  const systems = settle(agentSystems, "agents");
  if (systems) {
    patch.agents = systems.teammates
      .filter((row) => Boolean(row?.id && row?.name))
      .map(teammateToBootAgent);
  }

  const deptList = settle(companyDepts, "analytics");
  const rosterList = settle(companyRoster, "analytics");
  if (deptList) {
    patch.departments = companyDepartments(
      deptList as CompanyDepartmentView[],
      (rosterList as CompanyPositionView[] | null) ?? [],
    );
  }

  if (work.filesKnown) {
    const drive = toDrive(work.files);
    if (drive.driveRoots.length > 0) {
      patch.driveRoots = drive.driveRoots;
      patch.driveFolders = drive.driveFolders;
    }
  }

  if (Object.keys(domainErrors).length > 0) {
    patch.domainErrors = domainErrors;
  }
  return patch;
}
