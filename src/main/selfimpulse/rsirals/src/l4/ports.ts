/**
 * L4 ports: the ONLY boundary through which the harness-evolution layer may
 * touch other layers (safety HITL/audit, L2 rollouts, infra model clients).
 * Core shared types are imported directly per the cross-module contract;
 * everything else is an interface bound at composition time.
 *
 * DGM (arXiv:2505.22954) requires: a model client that proposes self-edits,
 * a HITL approval channel, and an audit log — all injected, never imported.
 */
import type {
  Approval,
  AuditEvent,
} from '../core/types/audit.js';
import type {
  CompletionOptions,
  CompletionResult,
  ModelMessage,
} from '../core/agent/ports.js';

/** LLM access port (structural subset of core ModelClient; infra binds SDKs). */
export interface ModelClient {
  readonly id: string;
  readonly model: string;
  complete(messages: ModelMessage[], options?: CompletionOptions): Promise<CompletionResult>;
  countTokens(text: string): Promise<number>;
}

/** HITL approval channel (port to src/safety policy/HITL module). */
export interface ApprovalGate {
  /** Create a pending approval for a high-risk action. */
  request(input: {
    traceId: string;
    subject: Approval['subject'];
    reason: string;
    now: number;
    timeoutMs: number;
  }): Promise<Approval>;
  /** Read the current decision state of an approval. */
  get(approvalId: string): Promise<Approval | null>;
  /** Block until the approval resolves, expires, or the signal fires. */
  awaitDecision(approvalId: string, signal?: AbortSignal): Promise<Approval>;
}

/** Audit log port (hash-chained, implemented by src/safety audit module). */
export interface AuditLogPort {
  append(event: Omit<AuditEvent, 'seq' | 'hash' | 'signature' | 'prevHash'>): Promise<AuditEvent>;
  readFrom(seq: number, limit?: number): Promise<AuditEvent[]>;
  latestSeq(): Promise<number>;
  verifyChain(): Promise<{ ok: boolean; error?: string; checked: number }>;
}

/**
 * Harness source access: read/write the variant's harness source tree. L4
 * never touches the live agent tree — variants are materialized into
 * isolated working copies managed through this port.
 */
export interface HarnessSourceStore {
  /** List file paths (relative, '/'-separated) currently in the tree. */
  listFiles(prefix?: string): Promise<string[]>;
  /** Read one file's content; throws when missing. */
  readFile(path: string): Promise<string>;
  /** Write one file's content. */
  writeFile(path: string, content: string): Promise<void>;
  /** Delete a file (rarely used; renames are expressed as write+delete). */
  deleteFile(path: string): Promise<void>;
  /** Stable digest of the whole tree (path->hash canonicalized). */
  treeHash(): Promise<string>;
  /** Copy the tree into a fresh isolated working copy. */
  fork(): Promise<HarnessSourceStore>;
}

/**
 * Benchmark execution adapter port (Polyglot / SWE-bench-style). A variant
 * is evaluated by running each task against the materialized harness.
 */
export interface BenchmarkExecutor {
  readonly id: string;
  /** Deterministic task ids for a benchmark, in fixed order. */
  taskIds(benchmarkId: string): Promise<string[]>;
  /** Execute one (variant, task) pair under a seed; must honor cancellation. */
  runTask(input: {
    benchmarkId: string;
    taskId: string;
    variantId: string;
    seed: number;
    sources: HarnessSourceStore;
    signal?: AbortSignal;
  }): Promise<BenchmarkTaskOutcome>;
}

/** Outcome of a single benchmark task execution. */
export interface BenchmarkTaskOutcome {
  taskId: string;
  success: boolean;
  /** Normalized score in [0,1]. */
  score: number;
  durationMs: number;
  tokensUsed: number;
  /** Verifier/explanation detail for the audit trail. */
  detail?: string;
  /** Non-fatal warnings (timeout near-miss, retries). */
  warnings?: string[];
}
