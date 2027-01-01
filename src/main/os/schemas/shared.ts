/**
 * SelfImpulse OS — schemas/shared
 *
 * The platform data model: entities that exist in BOTH spaces with the same
 * shape but never the same database. Mirrors the SQL model in the build spec
 * (conversations, messages, memories, files, connections, tasks, approvals,
 * schedules, audit_log) with TS precision: content fields are stored
 * encrypted (content_enc) and surfaced as envelopes.
 */

import type { Space } from "../kernel/space";

/* ---------------------------------------------------------------- */
/* Enumerations                                                      */
/* ---------------------------------------------------------------- */

export type Role = "user" | "assistant" | "system";

export type MemorySourceKind = "user" | "agent_inferred" | "file" | "connector";

export type MemorySensitivity = "normal" | "sensitive";

export type ConversationMode = "chat" | "off_record";

export type TaskStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "done"
  | "failed"
  | "stopped";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type ConnectionProvider =
  | "google"
  | "microsoft"
  | "slack"
  | "github"
  | "notion"
  | "travel"
  | "bank"
  | "mail";

export type AuditActor = "user" | "agent" | "bridge" | "system";

export type NotificationKind =
  | "approval"
  | "reminder"
  | "deadline"
  | "bill"
  | "trip"
  | "reply"
  | "system";

/* ---------------------------------------------------------------- */
/* Users / conversations / messages                                  */
/* ---------------------------------------------------------------- */

export interface OsUser {
  id: string;
  createdAt: string;
  timezone: string;
  locale: string;
  displayName: string;
}

export interface Conversation {
  id: string;
  userId: string;
  space: Space;
  title: string;
  mode: ConversationMode;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview: string | null; // content-blind preview (first 90 chars sealed)
}

export interface Message {
  id: string;
  conversationId: string;
  role: Role;
  /** Sealed envelope — content_enc in the spec. */
  contentEnc: string;
  createdAt: string;
  /** Tool activity attached to assistant turns. */
  toolTrace?: ToolTraceEvent[];
  /** Model that produced this turn (for the cost screen). */
  modelTag?: string;
}

export interface ToolTraceEvent {
  tool: string;
  at: string;
  status: "executed" | "refused" | "awaiting_approval" | "failed";
  summaryBlind: string; // content-blind summary for UI
  latencyMs: number;
}

/* ---------------------------------------------------------------- */
/* Memories                                                          */
/* ---------------------------------------------------------------- */

export type MemoryType =
  // Home memory families
  | "people"
  | "life_fact"
  | "sensitive"
  | "record"
  | "moment"
  // Desk memory families
  | "client"
  | "project"
  | "method"
  | "technical"
  | "open_loop"
  // Shared
  | "preference";

export interface MemoryRecord {
  id: string;
  userId: string;
  space: Space;
  type: MemoryType;
  contentEnc: string;
  /** Plain summary for the memory screen (coarse, user-controlled length). */
  summary: string;
  /** TF-hash embedding vector, sealed at rest (embeddings reveal content). */
  embeddingEnc: string;
  sourceKind: MemorySourceKind;
  sourceRef: string | null;
  sensitivity: MemorySensitivity;
  /** 0..1 — inferred items start at 0.6 and are labelled, never stored as fact. */
  confidence: number;
  /** Expiry (TTL): derived data (Google) expires within 30 days. */
  expiresAt: string | null;
  /** Client/project compartment for Desk memories; null on Home. */
  compartment: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface MemoryWriteProposal {
  type: MemoryType;
  content: string;
  sourceKind: MemorySourceKind;
  sourceRef: string | null;
  sensitivity: MemorySensitivity;
  confidence: number;
  compartment?: string | null;
}

/* ---------------------------------------------------------------- */
/* Files                                                             */
/* ---------------------------------------------------------------- */

export type FileSource = "upload" | "agent" | "connector" | "vault";

export interface FileRecord {
  id: string;
  userId: string;
  space: Space;
  path: string; // inside the space's vault root
  mime: string;
  bytesEnc: string; // sealed (small) or ref to blob envelope
  sizeBytes: number;
  keyRef: string; // keyring fingerprint
  sourceKind: FileSource;
  expiresAt: string | null;
  createdAt: string;
}

/* ---------------------------------------------------------------- */
/* Connections                                                       */
/* ---------------------------------------------------------------- */

export interface Connection {
  id: string;
  userId: string;
  space: Space;
  provider: ConnectionProvider;
  /** Token stored in the secrets vault; only its handle lives here. */
  tokenRef: string;
  scopes: string[];
  status: "connected" | "disconnected" | "expired";
  connectedAt: string;
  disconnectedAt: string | null;
}

/* ---------------------------------------------------------------- */
/* Tasks / approvals / checkpoints                                   */
/* ---------------------------------------------------------------- */

export interface TaskRecord {
  id: string;
  userId: string;
  space: Space;
  goal: string;
  status: TaskStatus;
  /** Steps executed so far (for the task board progress). */
  steps: number;
  budgetLimitUnits: number;
  spentUnits: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastErrorBlind: string | null;
  /** Latest checkpoint reference for pause/resume. */
  checkpointRef: string | null;
  createdAt: string;
}

export interface ToolCallPlan {
  tool: string;
  argsJson: string;
}

export interface ApprovalPreview {
  /** Human sentence: what will happen, what it costs, who it affects. */
  headline: string;
  recipient: string | null;
  amountOrCount: string | null;
  reversible: boolean;
  /** Where the data would go (for stronger confirmation on untrusted input). */
  dataDestination: string | null;
}

export interface ApprovalRecord {
  id: string;
  taskId: string | null;
  userId: string;
  space: Space;
  tool: string;
  /** SHA-256 of the exact arguments — the approval binds to this hash. */
  argsHash: string;
  previewJson: string;
  status: ApprovalStatus;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  createdAt: string;
}

export interface CheckpointRecord {
  id: string;
  taskId: string;
  space: Space;
  /** Sealed full loop state: messages, tool results, counters. */
  stateEnc: string;
  stepIndex: number;
  createdAt: string;
}

/* ---------------------------------------------------------------- */
/* Schedules / audit / notifications                                 */
/* ---------------------------------------------------------------- */

export interface ScheduleRecord {
  id: string;
  userId: string;
  space: Space;
  cron: string;
  instruction: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  userId: string;
  space: Space;
  actor: AuditActor;
  action: string;
  /** Content-blind object reference (ids allowed, never content). */
  objectRef: string;
  result: "ok" | "refused" | "error";
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  space: Space;
  kind: NotificationKind;
  /** Home lock-screen text is always content-blind: "1 private item". */
  titleBlind: string;
  /** In-app body (only rendered inside the unlocked space). */
  bodyEnc: string;
  readAt: string | null;
  createdAt: string;
}

/* ---------------------------------------------------------------- */
/* Space-rooted envelope                                             */
/* ---------------------------------------------------------------- */

/** All persisted records are stamped with their space — the storage layer
 *  refuses rows whose stamp mismatches the pool's space (belt + braces). */
export interface SpaceStamped {
  space: Space;
}

export const TABLES = [
  "users",
  "conversations",
  "messages",
  "memories",
  "files",
  "connections",
  "tasks",
  "approvals",
  "checkpoints",
  "schedules",
  "audit",
  "notifications",
] as const;

export type TableName = (typeof TABLES)[number];
