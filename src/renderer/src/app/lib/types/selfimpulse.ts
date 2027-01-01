/* ============================================================================
   SELFIMPULSE — Domain type system
   ----------------------------------------------------------------------------
   The shared contract for every module in the company operating system.
   Covers the SelfImpulse product surface: agents, sessions,
   swarms, triggers, computers, drive, memory, review, connectors, models.
   Treat every field here as law — modules import from this file only.
   ========================================================================= */

/* ————————————————————————————————————————————————————————
   Modules & navigation
   ———————————————————————————————————————————————————————— */

/** Every routable module of the single-route workspace shell. */
export type ModuleId =
  | "home"
  | "sessions"
  | "session"
  | "agents"
  | "organizations"
  | "assemblers"
  | "apps"
  | "goals"
  | "review"
  | "inbox"
  | "schedule"
  | "support"
  | "memory"
  | "drive"
  | "connectors"
  | "channels"
  | "extensions"
  | "computer"
  | "browser"
  | "proceeder"
  | "analytics"
  | "activity"
  | "live"
  | "desk"
  | "proof"
  | "enterprise"
  | "people"
  | "roadmap"
  | "billing"
  | "security"
  | "docs"
  | "spaces"
  | "settings"
  | "guide"
  | "whatsnew"
  | "profile"
  | "durable"
  | "finops"
  | "fleet"
  | "kernel"
  | "a11y";

export type NavSection = "workspace" | "company" | "customize" | "system";

export interface NavItem {
  id: ModuleId;
  label: string;
  /** icon component name from lucide-react */
  icon: string;
  section: NavSection;
  /** short description shown in the command palette */
  description: string;
  /** keyboard shortcut hint, e.g. "G H" */
  kbd?: string;
  /** badge count (unread inbox, open reviews...) */
  badge?: number;
}

/* ————————————————————————————————————————————————————————
   Time & common primitives
   ———————————————————————————————————————————————————————— */

export type ISODate = string;

export type Currency = "USD";

export interface Money {
  amount: number;
  currency: Currency;
}

export interface UsageSpan {
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

export interface TimeWindow {
  from: ISODate;
  to: ISODate;
}

/* ————————————————————————————————————————————————————————
   Agents — the company's AI workers
   ———————————————————————————————————————————————————————— */

export type AgentStatus =
  | "active"
  | "working"
  | "waiting"
  | "sleeping"
  | "error"
  | "draft";

export type PermissionMode = "read_only" | "default" | "auto_approve" | "plan_first";

export interface AgentPermission {
  /** tool or capability name, e.g. "terminal.exec", "web.search" */
  name: string;
  mode: PermissionMode;
  /** who approves when mode is not auto_approve */
  approver: "human" | "supervisor" | "auto";
}

export interface AgentStats {
  sessionsCompleted: number;
  successRate: number; // 0–1
  totalTokens: number;
  totalCost: number;
  avgTurnsPerSession: number;
  avgSessionMinutes: number;
  lastActiveAt: ISODate;
}

export interface OsAgent {
  id: string;
  name: string;
  /** short codename shown in tight places, e.g. "atlas" */
  slug: string;
  title: string;
  role: string;
  department: DepartmentId;
  status: AgentStatus;
  /** one-line purpose ("Writes landing pages from brand tokens...") */
  description: string;
  /** 2–4 sentence operating bio */
  bio: string;
  /** system prompt excerpt used by the session runtime */
  prompt: string;
  modelId: string;
  temperature: number;
  permissions: AgentPermission[];
  skills: string[]; // skill slugs
  tools: string[];
  commands: string[]; // slash commands it answers to
  connectors: string[]; // connector ids
  accentIndex: number; // 0-5 — picks from the semantic accent ramp
  glyph: string; // single letter for avatars
  stats: AgentStats;
  createdAt: ISODate;
  isPrimary: boolean;
  /** hourly cost ceiling before it pauses and asks */
  budgetPerSession: number;
}

export type DepartmentId =
  | "engineering"
  | "product"
  | "design"
  | "growth"
  | "sales"
  | "support"
  | "operations"
  | "finance"
  | "legal"
  | "people";

export interface Department {
  id: DepartmentId;
  name: string;
  description: string;
  colorToken: string; // tailwind color token name
  leadAgentId: string;
  headcountAgents: number;
  headcountHumans: number;
}

/* ————————————————————————————————————————————————————————
   Models & providers
   ———————————————————————————————————————————————————————— */

export type ProviderStatus =
  | "connected"
  | "degraded"
  | "disconnected"
  | "rate_limited";

export type Capability =
  | "text"
  | "vision"
  | "audio"
  | "video"
  | "tools"
  | "reasoning"
  | "json"
  | "embeddings";

export interface OsModel {
  id: string;
  name: string;
  providerId: string;
  contextWindow: number;
  maxOutputTokens: number;
  /** USD per million input / output tokens */
  pricing: { input: number; output: number };
  speedTokensPerSec: number;
  capabilities: Capability[];
  tier: "frontier" | "balanced" | "fast" | "cheap" | "local";
  releasedAt: ISODate;
  notes?: string;
}

export interface OsProvider {
  id: string;
  name: string;
  slug: string;
  status: ProviderStatus;
  /** "api_key" | "oauth" | "custom gateway" */
  authKind: "api_key" | "oauth" | "gateway";
  hasCredential: boolean;
  defaultBaseUrl: string;
  modelsCount: number;
  spendMonth: number;
  latencyMs: number;
  uptime: number; // 0–1
  docsUrl: string;
  glyph: string;
  category: "major" | "open" | "regional" | "specialized";
}

/* ————————————————————————————————————————————————————————
   Sessions — one conversation, one computer
   ———————————————————————————————————————————————————————— */

export type SessionStatus =
  | "running"
  | "waiting"
  | "sleeping"
  | "done"
  | "error"
  | "queued";

export type SessionSource =
  | "web"
  | "slack"
  | "teams"
  | "email"
  | "trigger"
  | "webhook"
  | "loop"
  | "handoff"
  | "api";

export interface SessionLabel {
  name: string;
  colorToken: string;
}

export interface OsSessionSummary {
  id: string;
  agentId: string;
  title: string;
  status: SessionStatus;
  source: SessionSource;
  spaceId: string | null;
  labels: SessionLabel[];
  startedAt: ISODate;
  updatedAt: ISODate;
  turns: number;
  usage: UsageSpan;
  /** open change request attached to this session, if any */
  changeRequestId: string | null;
  /** the session's cloud computer, if it has one */
  computerId: string | null;
  starred: boolean;
  /** last message preview (for hover cards) */
  preview: string;
}

import type { TaskProof } from "@shared/types";

export interface SessionToolCall {
  id: string;
  tool: string;
  input: string;
  output: string;
  status: "running" | "done" | "error";
  /** measured span; absent when the record carries none (never a fake 0) */
  durationMs?: number;
}

export interface OsTurn {
  id: string;
  role: "user" | "agent" | "system" | "tool";
  agentId?: string;
  content: string;
  thinking?: string;
  toolCalls?: SessionToolCall[];
  startedAt: ISODate;
  durationMs: number;
  model?: string;
  tokens?: { input: number; output: number };
  /** why this reply failed, when it did */
  error?: string;
  /** proof of work attached when the turn's run finished */
  proof?: TaskProof;
}

/** A session with its full turn log. `turns` becomes the turn list itself. */
export type OsSessionDetail = Omit<OsSessionSummary, "turns"> & {
  turns: OsTurn[];
  /** why the last run failed, when it did */
  error?: string;
  handoffFrom?: string;
  handoffsTo?: string[];
};

/* ————————————————————————————————————————————————————————
   Spaces — session groups
   ———————————————————————————————————————————————————————— */

export interface OsSpace {
  id: string;
  name: string;
  description: string;
  colorToken: string;
  createdAt: ISODate;
  sessionCount: number;
  pinned: boolean;
}

/* ————————————————————————————————————————————————————————
   Triggers — what starts agents with nobody at the keyboard
   ———————————————————————————————————————————————————————— */

export type TriggerKind =
  | "schedule"
  | "webhook"
  | "connector_event"
  | "app_event"
  | "change_request_merged"
  | "loop";

export interface OsTrigger {
  id: string;
  name: string;
  kind: TriggerKind;
  agentId: string;
  /** cron expression, URL path, or event filter */
  pattern: string;
  /** human sentence describing the pattern */
  patternLabel: string;
  enabled: boolean;
  /** code filter that drops noise before any model runs */
  filter: string;
  lastFiredAt: ISODate | null;
  nextFireAt: ISODate | null;
  firesPerWeek: number;
  recentRuns: { at: ISODate; ok: boolean; sessionId: string | null }[];
}

/* ————————————————————————————————————————————————————————
   Skills — the company's reusable competencies
   ———————————————————————————————————————————————————————— */

export interface OsSkill {
  id: string;
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  installs: number;
  /** the SKILL.md front-matter, rendered as YAML in the viewer */
  yaml: string;
  commands: { name: string; description: string; argsHint?: string }[];
  /** which agents have this skill installed */
  installedOn: string[];
  tools: string[];
  updatedAt: ISODate;
  official: boolean;
}

/* ————————————————————————————————————————————————————————
   Connectors — 3,000+ apps, one graph
   ———————————————————————————————————————————————————————— */

export type ConnectorStatus = "connected" | "disconnected" | "error" | "available";

export type ConnectorCategory =
  | "communication"
  | "productivity"
  | "developer"
  | "data"
  | "crm"
  | "finance"
  | "design"
  | "cloud"
  | "social"
  | "support";

export interface OsConnector {
  id: string;
  name: string;
  slug: string;
  category: ConnectorCategory;
  status: ConnectorStatus;
  glyph: string;
  accentIndex: number;
  description: string;
  /** event types the connector can emit */
  events: string[];
  scopes: string[];
  connectedAt: ISODate | null;
  lastSyncAt: ISODate | null;
  eventsPerMonth: number;
  /** number of agents using it */
  usedByAgents: string[];
  /** true when credentials are held in the company vault */
  vaulted: boolean;
}

/* ————————————————————————————————————————————————————————
   Apps — artifacts agents build and host
   ———————————————————————————————————————————————————————— */

export type AppStatus = "building" | "running" | "stopped" | "failed" | "draft";

export interface OsApp {
  id: string;
  name: string;
  description: string;
  status: AppStatus;
  url: string;
  framework: "next" | "react" | "static" | "streamlit" | "fastapi" | "bun";
  agentId: string;
  port: number;
  deployedAt: ISODate;
  commitSha: string;
  buildSeconds: number;
  sizeKb: number;
  requestsLast7d: number;
  /** build log lines for the build drawer */
  buildLog: string[];
  stack: string[];
  repoPath: string;
}

/* ————————————————————————————————————————————————————————
   Goals & Outcomes — long-horizon work with a definition of done
   ———————————————————————————————————————————————————————— */

export type GoalStatus =
  | "in_progress"
  | "verifying"
  | "blocked"
  | "done"
  | "paused";

export interface GoalCheckin {
  id: string;
  at: ISODate;
  note: string;
  progress: number; // 0–1 at checkin time
  byAgentId: string;
}

export interface OsGoal {
  id: string;
  title: string;
  /** the definition of done — a verifier session must confirm it */
  definitionOfDone: string;
  status: GoalStatus;
  progress: number; // 0–1
  ownerAgentId: string;
  verifierAgentId: string;
  parentGoalId: string | null;
  checkins: GoalCheckin[];
  wakeSchedule: string;
  etaHours: number;
  spentHours: number;
  linkedSessionIds: string[];
  createdAt: ISODate;
}

/* ————————————————————————————————————————————————————————
   Review — change requests a person approves
   ———————————————————————————————————————————————————————— */

export type ChangeRequestStatus =
  | "open"
  | "changes_requested"
  | "approved"
  | "merged"
  | "closed";

export type DiffFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface DiffHunk {
  /** "@@ -12,7 +12,9 @@" */
  header: string;
  lines: { type: "add" | "del" | "ctx" | "meta"; text: string }[];
}

export interface ChangeRequestFile {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface ReviewComment {
  id: string;
  authorId: string; // agent or member id
  body: string;
  at: ISODate;
  resolved: boolean;
  file?: string;
  line?: number;
}

export interface OsChangeRequest {
  id: string;
  number: number;
  title: string;
  agentId: string;
  branch: string;
  status: ChangeRequestStatus;
  summary: string;
  files: ChangeRequestFile[];
  additions: number;
  deletions: number;
  createdAt: ISODate;
  updatedAt: ISODate;
  comments: ReviewComment[];
  checks: { name: string; status: "pass" | "fail" | "running"; detail: string }[];
  reviewerId: string;
}

/* ————————————————————————————————————————————————————————
   Memory & Drive — company knowledge and files
   ———————————————————————————————————————————————————————— */

export type MemoryKind = "doc" | "note" | "thread_summary" | "skill_proposal";

export interface OsMemoryDoc {
  id: string;
  title: string;
  kind: MemoryKind;
  tags: string[];
  updatedAt: ISODate;
  content: string;
  pinned: boolean;
  authorId: string;
  words: number;
}

export type DriveNodeKind = "folder" | "file";

export interface OsDriveNode {
  id: string;
  name: string;
  kind: DriveNodeKind;
  children?: OsDriveNode[];
  language?: string;
  sizeBytes?: number;
  updatedAt?: ISODate;
  /** file content, lazily rendered by the viewer */
  content?: string;
  /** who last touched it */
  lastAgentId?: string;
}

export interface OsDriveFolder {
  id: string;
  name: string;
  description: string;
  icon: string;
  nodeCount: number;
  updatedAt: ISODate;
}

/* ————————————————————————————————————————————————————————
   Inbox — human messages routed from every channel
   ———————————————————————————————————————————————————————— */

export type InboxChannel = "slack" | "email" | "teams" | "web" | "sms";

export interface InboxReply {
  id: string;
  authorId: string;
  body: string;
  at: ISODate;
}

export interface OsMessage {
  id: string;
  threadId: string;
  fromId: string; // member or agent
  channel: InboxChannel;
  subject: string;
  body: string;
  at: ISODate;
  unread: boolean;
  starred: boolean;
  labels: string[];
  replies: InboxReply[];
  /** agent session spawned from this message, if any */
  sessionId: string | null;
}

/* ————————————————————————————————————————————————————————
   Computers — isolated cloud machines per session
   ———————————————————————————————————————————————————————— */

export type ComputerStatus =
  | "running"
  | "sleeping"
  | "waking"
  | "stopped"
  | "provisioning";

export interface OsComputer {
  id: string;
  sessionId: string | null;
  agentId: string;
  status: ComputerStatus;
  template: string; // sandbox template: "node-22", "python-312"...
  specs: { vcpu: number; ramGb: number; diskGb: number };
  region: string;
  uptimeMinutes: number;
  /** sleep timer: minutes since last turn before it sleeps */
  idleSleepMin: number;
  ports: { port: number; service: string; publicUrl?: string }[];
  installedTools: string[];
  costPerHour: number;
}

/* ————————————————————————————————————————————————————————
   Team — the humans in the loop
   ———————————————————————————————————————————————————————— */

export type MemberRole =
  | "owner"
  | "admin"
  | "approver"
  | "member"
  | "viewer";

export interface OsMember {
  id: string;
  name: string;
  email: string;
  role: MemberRole;
  title: string;
  glyph: string;
  accentIndex: number;
  createdAt: ISODate;
  lastActiveAt: ISODate;
  approvesReviews: boolean;
  notificationsDigest: "instant" | "daily" | "off";
}

/* ————————————————————————————————————————————————————————
   Audit — the company's event ledger
   ———————————————————————————————————————————————————————— */

export type AuditSeverity = "info" | "notice" | "warning" | "critical";

export interface OsAuditEvent {
  id: string;
  at: ISODate;
  actorKind: "agent" | "human" | "trigger" | "system";
  actorId: string;
  action: string; // "session.start", "tool.call", "review.merge"...
  target: string;
  severity: AuditSeverity;
  detail: string;
  meta?: Record<string, string | number | boolean>;
}

/* ————————————————————————————————————————————————————————
   Analytics — usage series & KPIs
   ———————————————————————————————————————————————————————— */

export interface SeriesPoint {
  t: ISODate;
  v: number;
}

export interface TokenSeries {
  input: SeriesPoint[];
  output: SeriesPoint[];
  cost: SeriesPoint[];
}

export interface KpiStat {
  id: string;
  label: string;
  value: string;
  delta: number; // signed percent vs previous window
  spark: number[];
  intent: "good" | "bad" | "flat";
}

export interface DepartmentLoad {
  departmentId: DepartmentId;
  sessions: number;
  tokens: number;
  cost: number;
  successRate: number;
}

/* ————————————————————————————————————————————————————————
   Swarms — many agents, one workflow
   ———————————————————————————————————————————————————————— */

export type SwarmNodeKind = "lead" | "agent" | "tool" | "handoff";

export interface SwarmNode {
  id: string;
  label: string;
  kind: SwarmNodeKind;
  agentId?: string;
  status: "idle" | "running" | "done" | "error";
  x: number; // 0–100 layout coords
  y: number;
  detail: string;
}

export interface SwarmEdge {
  from: string;
  to: string;
  label: string;
  status: "queued" | "active" | "done";
}

export interface OsSwarm {
  id: string;
  name: string;
  description: string;
  sessionId: string;
  nodes: SwarmNode[];
  edges: SwarmEdge[];
  startedAt: ISODate;
  status: "running" | "done" | "failed";
}
