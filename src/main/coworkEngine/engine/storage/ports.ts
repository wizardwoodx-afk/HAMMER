/**
 * Storage ports — the persistence boundary (hexagonal adapter side).
 *
 * The engine defines what it needs; the deployment shell binds an
 * implementation. Two ship in this repo:
 * - `InMemoryStorage` (this package) — headless runs, tests, replay sandboxes.
 * - Durable storage bound by the desktop shell (production).
 *
 * Rules:
 * - Stores never throw for "not found" — they return null / empty arrays.
 * - Stores never redact; they receive already-redacted content (governance
 *   runs BEFORE persistence; Spec §3.4).
 * - Every mutating method is idempotent where practical (upsert semantics).
 */

import type { EventSink, LedgerRecord } from "../events/ledger";
import type { BudgetEntryRecord } from "../shared/gateway";
import type { CheckpointRecord, RunStatus, RunSummary } from "../shared/run";
import type { PermissionChoice, PermissionQuestion } from "../shared/tool";

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export interface RunRecord {
  runId: string;
  goal: string;
  workspaceRoot: string;
  principal: string;
  status: RunStatus;
  mode: string;
  configJson: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  answer: string | null;
  failure: string | null;
  /** Denormalized economics for dashboards (source of truth is budget entries). */
  costUsd: number;
  parentRunId: string | null;
}

export interface MemoryRecordData {
  id: string;
  kind: "preference" | "fact" | "procedure" | "lesson";
  content: string;
  scope: "run" | "workspace" | "org";
  /** Embedding vector; produced by the memory module's indexer. */
  embedding: number[] | null;
  source: { runId: string; eventId?: string };
  createdAt: string;
}

export interface SkillRecordData {
  name: string;
  dir: string;
  description: string;
  whenToUse: string;
  status: "proposed" | "approved" | "rejected" | "disabled";
  body: string;
  scripts: string[];
  provenance: { runId: string; eventIds?: string[] } | null;
  embedding: number[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface PolicyRecordData {
  id: string;
  name: string;
  version: number;
  scope: "org" | "workspace";
  workspaceRoot: string | null;
  /** Cedar-like DSL source (see governance/policy). */
  source: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRecordData {
  questionId: string;
  runId: string;
  tool: string;
  argsJson: string;
  riskLevel: string;
  consequence: string;
  options: PermissionChoice[];
  status: "pending" | "answered";
  choice: PermissionChoice | null;
  createdAt: string;
  answeredAt: string | null;
}

export interface RedactionEntryData {
  placeholder: string;
  runId: string;
  /** Reversible mapping held in the vault — base64 of the original. */
  cipherText: string;
  /** Non-sensitive classifier tag: "api_key", "email", ... */
  kind: string;
  hint: string;
  createdAt: string;
}

export interface SessionRecordData {
  id: string;
  tokenHash: string;
  principal: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  meta: Record<string, string>;
}

export interface ArtifactRecord {
  runId: string;
  key: string;
  ref: string;
  bytes: number;
  digest: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Store ports
// ---------------------------------------------------------------------------

export interface RunStore {
  upsert(record: RunRecord): Promise<void>;
  get(runId: string): Promise<RunRecord | null>;
  list(options?: { workspaceRoot?: string; limit?: number; statuses?: RunStatus[] }): Promise<RunRecord[]>;
  setStatus(runId: string, status: RunStatus, patch: Partial<Pick<RunRecord, "endedAt" | "answer" | "failure" | "costUsd">>): Promise<void>;
}

export interface EventStore {
  /** Create a sink bound to a run's ledger (write-through). */
  sinkFor(runId: string): EventSink;
  latestSeq(runId: string): Promise<number>;
  readRange(runId: string, fromSeq: number, toSeq: number): Promise<LedgerRecord[]>;
  /** Integrity check delegated to storage when the in-memory ledger is gone. */
  headHash(runId: string): Promise<string | null>;
}

export interface MemoryStore {
  record(data: MemoryRecordData): Promise<void>;
  get(id: string): Promise<MemoryRecordData | null>;
  listByScope(scope: MemoryRecordData["scope"], limit?: number): Promise<MemoryRecordData[]>;
  /** All records with embeddings (for retrieval-time vector search). */
  listWithEmbeddings(scope?: MemoryRecordData["scope"]): Promise<MemoryRecordData[]>;
  remove(id: string): Promise<boolean>;
}

export interface SkillStore {
  upsert(data: SkillRecordData): Promise<void>;
  get(name: string): Promise<SkillRecordData | null>;
  list(status?: SkillRecordData["status"]): Promise<SkillRecordData[]>;
  setStatus(name: string, status: SkillRecordData["status"]): Promise<void>;
}

export interface PolicyStore {
  upsert(data: PolicyRecordData): Promise<void>;
  list(options?: { scope?: PolicyRecordData["scope"]; workspaceRoot?: string; enabledOnly?: boolean }): Promise<PolicyRecordData[]>;
  remove(id: string): Promise<boolean>;
}

export interface CheckpointStore {
  create(data: CheckpointRecord & { content: Record<string, string> }): Promise<void>;
  listByRun(runId: string): Promise<Array<CheckpointRecord & { content: Record<string, string> }>>;
  get(id: string): Promise<(CheckpointRecord & { content: Record<string, string> }) | null>;
}

export interface ApprovalStore {
  create(question: PermissionQuestion & { argsJson: string }): Promise<void>;
  resolve(questionId: string, choice: PermissionChoice, at: string): Promise<ApprovalRecordData | null>;
  get(questionId: string): Promise<ApprovalRecordData | null>;
  listByRun(runId: string): Promise<ApprovalRecordData[]>;
  pending(runId?: string): Promise<ApprovalRecordData[]>;
}

export interface BudgetStore {
  append(entry: BudgetEntryRecord): Promise<void>;
  entriesByRun(runId: string): Promise<BudgetEntryRecord[]>;
  totals(runId?: string): Promise<{ costUsd: number; inputTokens: number; outputTokens: number; cachedInputTokens: number }>;
}

export interface RedactionVaultStore {
  put(entry: RedactionEntryData): Promise<void>;
  reveal(placeholder: string): Promise<RedactionEntryData | null>;
  listByRun(runId: string): Promise<RedactionEntryData[]>;
}

export interface SessionStore {
  create(data: SessionRecordData): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<SessionRecordData | null>;
  touch(id: string, at: string): Promise<void>;
  expire(id: string): Promise<void>;
}

export interface ArtifactStore {
  write(runId: string, key: string, content: string): Promise<ArtifactRecord>;
  read(ref: string): Promise<{ content: string; record: ArtifactRecord } | null>;
  listByRun(runId: string): Promise<ArtifactRecord[]>;
}

/** Aggregate of all persistence ports. */
export interface StoragePorts {
  runs: RunStore;
  events: EventStore;
  memory: MemoryStore;
  skills: SkillStore;
  policies: PolicyStore;
  checkpoints: CheckpointStore;
  approvals: ApprovalStore;
  budget: BudgetStore;
  redactionVault: RedactionVaultStore;
  sessions: SessionStore;
  artifacts: ArtifactStore;
}

/** Convert a run record to the summary shape the UI consumes. */
export function runRecordToSummary(r: RunRecord): RunSummary {
  return {
    runId: r.runId,
    goal: r.goal,
    status: r.status,
    mode: r.mode as RunSummary["mode"],
    createdAt: r.createdAt,
    endedAt: r.endedAt ?? undefined,
    stepStats: { total: 0, done: 0, failed: 0, skipped: 0, running: 0 },
    costUsd: r.costUsd,
    tokens: { input: 0, output: 0, cached: 0 },
    answer: r.answer ?? undefined,
    failure: r.failure ?? undefined,
  };
}
