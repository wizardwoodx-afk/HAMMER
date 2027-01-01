// runtime/types.ts — the public type surface of the composition layer.
/**
 * Everything the service shell (and the runtime's own files) share: the
 * dependency bundle `createCoWork` consumes ({@link CoWorkDeps}), the
 * engine-level configuration ({@link EngineConfig}), the runtime-side
 * permission DTO ({@link PermissionRequest}), the per-run statistics
 * ({@link RunStats}), and the precise {@link CoWorkApi} surface the agent
 * service programs against (Spec §7.4/§7.5 — one typed boundary, no leaks).
 *
 * Internal wiring types (RuntimeDeps & friends) live next to the orchestrator
 * in `runLoop.ts`; this file holds ONLY public contracts.
 */

import type { Budget } from "../shared/gateway";
import type {
  MemoryRecordData,
  PolicyRecordData,
  RunRecord,
  SkillRecordData,
  StoragePorts,
} from "../storage/ports";
import type { CheckpointRecord } from "../shared/run";
import type { MemoryRecordInput } from "../memory";
import type { Host } from "../host/types";
import type { LlmTransport } from "../host/llm";
import type { PageReaderTransport, WebSearchTransport } from "../host/web";
import type { PrincipalInfo, RunStatus, RunSummary } from "../shared/run";
import type { PlanStep } from "../shared/plan";
import type { PermissionChoice, RiskLevel } from "../shared/tool";
import type { ToolDefinition } from "../shared/tool";
import type { EventEnvelope } from "../events/schema";
import type { GovernorTickResult } from "../economics";
import type { MetricsSnapshot } from "../observability";
import type { ReplayResult } from "./replay";
import type { RunHandle } from "./runHandle";
import type { EnterpriseConfig, EnterpriseEvidenceExport, EnterprisePackApplyResult, EnterprisePolicyPack, EnterpriseSnapshot } from "../enterprise";

// ---------------------------------------------------------------------------
// Engine configuration
// ---------------------------------------------------------------------------

/**
 * Deployment-level configuration supplied by the application shell at
 * composition time. Per-run overrides come through {@link RunConfigInput}.
 */
export interface EngineConfig {
  /**
   * Org-level skill library directory (pass the skills dir itself; the
   * loader scans `<dir>/<name>/SKILL.md` one level deep). Absent ⇒ only
   * workspace skills load.
   */
  orgSkillsDir?: string;
  /** Workspace root used when a run does not name one explicitly. */
  defaultWorkspaceRoot: string;
  /** The acting identity for policy evaluation and audit lines. */
  principal: PrincipalInfo;
  /**
   * Provider-side model names for the two routing tiers; the composition
   * builds the default routing table from these (big → plan/critique/
   * synthesize, small → reason/summarize/extract/grade/reflect).
   */
  modelNames: { big: string; small: string };
  /** Budget defaults applied to runs that do not carry their own budget. */
  budgets?: Partial<Budget>;
  /**
   * Egress policy for `web.fetch` / MCP HTTP servers: allowed hosts and
   * whether private/loopback hosts may be reached (dev deployments only).
   */
  egress?: {
    allowedHosts?: string[];
    allowLocalNetwork?: boolean;
  };
  /** Organisation-level identity, quotas, classification and approval roles. */
  enterprise?: EnterpriseConfig;
}

/** Everything the engine needs from the deployment shell. */
export interface CoWorkDeps {
  /** Environment capabilities (fs, process, crypto, time, net). */
  host: Host;
  /** Persistence ports (runs, events, memory, skills, …). */
  storage: StoragePorts;
  /** LLM transports by provider id; the gateway is built over these. */
  llmTransports: LlmTransport[];
  /** Optional web search transport (`web.search`). */
  webSearch?: WebSearchTransport;
  /** Optional page reader transport (`web.fetch` reader mode). */
  pageReader?: PageReaderTransport;
  /** Application-provided tools registered alongside the engine builtins. */
  extraTools?: ToolDefinition<unknown, unknown>[];
  /** Engine-level configuration (see {@link EngineConfig}). */
  config: EngineConfig;
}

// ---------------------------------------------------------------------------
// Run creation input (per-run config, pre-validation)
// ---------------------------------------------------------------------------

/** What `createRun` accepts — `RunConfigSchema` input minus server defaults. */
export interface RunConfigInput {
  /** The goal text (1..4000 chars). */
  goal: string;
  /** Workspace root; defaults to `config.defaultWorkspaceRoot`. */
  workspaceRoot?: string;
  /** Principal string for the run; defaults to the engine principal id. */
  principal?: string;
  /** Planning mode; `auto` selects depth by heuristics. */
  mode?: "fast" | "deep" | "auto";
  /** Max concurrently dispatched steps (1..8). */
  maxParallel?: number;
  /** Replan budget for the whole run (0..5). */
  maxReplans?: number;
  /** Plan-review autonomy: `never` always waits, `low_risk` waits on high
   * risk or open questions, `all` auto-approves everything. */
  autoApprove?: "never" | "low_risk" | "all";
  /** Per-run budget override (merged over `EngineConfig.budgets`). */
  budget?: { maxCostUsd?: number; maxTokens?: number; warnAtRatio?: number };
  /** Context window target in tokens (compaction threshold basis). */
  contextWindowTokens?: number;
  /** Fill ratio at which compaction fires (0.5..0.95]. */
  compactionThresholdRatio?: number;
  /** Max compaction attempts per run (anti-thrash budget). */
  maxCompactionAttempts?: number;
  /** Hard cap for shell commands (ms). */
  shellTimeoutMs?: number;
  /** Extra labels for dashboards. */
  tags?: string[];
}

// ---------------------------------------------------------------------------
// Permissions (runtime-side DTO)
// ---------------------------------------------------------------------------

/**
 * A permission question as surfaced through the API. Mirrors the gate's
 * `PermissionQuestion` with the runtime-added `askedAt`; `argsPreview` is
 * already redacted (governance runs before persistence, Spec §3.4).
 */
export interface PermissionRequest {
  questionId: string;
  runId: string;
  tool: string;
  riskLevel: RiskLevel;
  consequence: string;
  argsPreview: Record<string, unknown>;
  options: PermissionChoice[];
  askedAt: string;
}

// ---------------------------------------------------------------------------
// Run statistics (dashboard / handle `stats()`)
// ---------------------------------------------------------------------------

/** Live per-run statistics; the numbers behind the UI progress header. */
export interface RunStats {
  runId: string;
  status: RunStatus;
  mode: string;
  stepStats: { total: number; done: number; failed: number; skipped: number; running: number };
  replansUsed: number;
  costUsd: number;
  tokens: { input: number; output: number; cached: number };
  /** Events appended so far (ledger count). */
  events: number;
  /** Latest outer grade, once the verifying phase has run. */
  grade?: { passed: boolean; score: number };
  createdAt: string;
  updatedAt: string;
}

/** One page of run events (the `afterSeq` cursor pattern, Spec §7.4). */
export interface RunEventsPage {
  events: EventEnvelope[];
  /** Highest seq known for the run (0 when the log is empty). */
  lastSeq: number;
}

/** A checkpoint without its file content (the restore list UI consumes). */
export type CheckpointSummary = CheckpointRecord;

/** Result of restoring a checkpoint through a run handle. */
export interface CheckpointRestoreOutcome {
  ok: boolean;
  checkpointId: string;
  filesRestored: number;
  skipped: Array<{ path: string; reason: string }>;
}

// ---------------------------------------------------------------------------
// Plan review (C2) — user edits applied at the approval gate
// ---------------------------------------------------------------------------

/**
 * User edits to a proposed plan, applied by `approvePlan`. Every field is
 * optional; `steps` REPLACES the step list (the planner's validator re-runs
 * on the merged plan — an invalid edit is rejected loudly, never executed).
 */
export interface PlanEdits {
  assumptions?: string[];
  openQuestions?: string[];
  steps?: PlanStep[];
}

// ---------------------------------------------------------------------------
// Health & snapshots
// ---------------------------------------------------------------------------

/** One subsystem health row. */
export interface HealthCheckRow {
  name: string;
  ok: boolean;
  detail: string;
}

/** Aggregated engine health — the settings/diagnostics panel's one call. */
export interface HealthReport {
  ok: boolean;
  checks: HealthCheckRow[];
  activeRuns: number;
}

/** Governor snapshot: per-active-run tick results plus global spend totals. */
export interface GovernorSnapshot {
  runs: GovernorTickResult[];
  totals: { costUsd: number; inputTokens: number; outputTokens: number; cachedInputTokens: number };
}

// ---------------------------------------------------------------------------
// Management passthrough payloads
// ---------------------------------------------------------------------------

/** Policy CRUD passthrough input (validated + parsed by the policy engine). */
export interface PolicyUpsertInput {
  id?: string;
  name: string;
  version: number;
  scope: "org" | "workspace";
  workspaceRoot?: string | null;
  source: string;
  enabled?: boolean;
}

/** Skill proposal input (the U2 capture queue's manual path). */
export interface SkillProposalInput {
  name: string;
  description: string;
  whenToUse: string;
  steps: string[];
  provenance?: { runId: string; eventIds?: string[] };
}

/** A persisted run as listed by `listRuns` (summary + record fields). */
export type RunListItem = RunSummary & {
  principal: string;
  parentRunId: string | null;
  tags: string[];
};

/** Memory API passthrough shapes. */
export type MemoryListItem = MemoryRecordData;
export type MemoryRecordInputDto = MemoryRecordInput;

// ---------------------------------------------------------------------------
// The engine API (what the service shell consumes)
// ---------------------------------------------------------------------------

/**
 * The composition root's public surface. Every method is defensive: typed
 * `EngineError`s on bad input, never raw internal throws (Spec §7.4 — the
 * IPC boundary must be a contract, not a leak).
 */
export interface CoWorkApi {
  /** Create a run and start the orchestration loop (returns immediately). */
  createRun(config: RunConfigInput): Promise<RunHandle>;
  /** List runs (most recent first), optionally filtered. */
  listRuns(query?: {
    workspaceRoot?: string;
    statuses?: RunStatus[];
    limit?: number;
  }): Promise<RunListItem[]>;
  /** Get a handle for a run: live when active, detached (read-only) when not. */
  getRun(runId: string): Promise<RunHandle | null>;
  /** Read a run's events after a cursor (the socket.io bridge's backfill). */
  getEvents(runId: string, afterSeq?: number): Promise<RunEventsPage>;
  /** Answer a pending permission question (C2 just-in-time prompts). */
  respondPermission(questionId: string, choice: PermissionChoice): Promise<void>;
  /** Pending permission questions, optionally scoped to one run. */
  pendingPermissions(runId?: string): Promise<PermissionRequest[]>;
  /** Resume an interrupted/paused/queued run from its event log (U3). */
  resume(runId: string): Promise<RunHandle>;
  /** Deterministic replay: read-only projection, no model or tool calls. */
  replay(runId: string, options?: { fromSeq?: number }): Promise<ReplayResult>;
  /** Fork a new run from a historical event (U3 time-travel debugging). */
  fork(runId: string, fromSeq: number, patch?: { goal?: string }): Promise<RunHandle>;
  /** Economics governor snapshot (per-active-run bands + global totals). */
  governorSnapshot(): Promise<GovernorSnapshot>;
  /** List stored policies. */
  listPolicies(options?: {
    scope?: PolicyRecordData["scope"];
    workspaceRoot?: string;
    enabledOnly?: boolean;
  }): Promise<PolicyRecordData[]>;
  /** Validate + upsert a policy (parse failures throw PolicyError). */
  upsertPolicy(input: PolicyUpsertInput): Promise<PolicyRecordData>;
  /** List skills by status. */
  listSkills(status?: SkillRecordData["status"]): Promise<SkillRecordData[]>;
  /** Promote a proposed skill to the approved library. */
  approveSkill(name: string, by?: string): Promise<{ name: string; path: string; bytes: number }>;
  /** Reject a proposed skill with a human-readable reason. */
  rejectSkill(name: string, reason: string): Promise<{ name: string; status: string }>;
  /** Propose a skill manually (enters the same approval queue as captures). */
  proposeSkill(candidate: SkillProposalInput): Promise<{ name: string; skillMd: string }>;
  /** List memory records by scope. */
  listMemory(scope?: MemoryRecordData["scope"], limit?: number): Promise<MemoryRecordData[]>;
  /** Record one atomic memory fact. */
  recordMemory(input: MemoryRecordInputDto): Promise<MemoryRecordData>;
  /** Aggregated subsystem health. */
  health(): Promise<HealthReport>;
  /** Organisation snapshot: tenant, classification, quotas, usage and readiness. */
  enterpriseSnapshot(activeRunsOverride?: number): Promise<EnterpriseSnapshot>;
  /** The built-in enterprise policy packs and whether each is applied. */
  listEnterprisePacks(): Promise<EnterprisePolicyPack[]>;
  /** Apply a policy pack to the real policy store. */
  applyEnterprisePack(packId: string): Promise<EnterprisePackApplyResult>;
  /** Export a signed, hash-addressed evidence bundle for one run. */
  exportEvidence(runId: string): Promise<EnterpriseEvidenceExport>;
  /** Live metrics snapshot (counters/gauges/histograms). */
  metrics(): MetricsSnapshot;
  /** Teardown: disconnect MCP servers, stop sweepers, drop active runs. */
  close(): Promise<void>;
}

/** Re-exported so consumers of `runtime/types` see the storage record shape. */
export type { RunRecord };
