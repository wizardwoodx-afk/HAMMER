/**
 * Safety-module ports (dependency inversion). src/safety may import core
 * freely, but other layers (l1–l4, agent, infra) are reachable ONLY through
 * the interfaces declared here so the safety layer stays independently
 * testable and cannot be coupled to loop internals.
 */

/** Minimal time port (compatible with core Clock implementations). */
export interface SafetyClock {
  now(): number;
}

/** System clock adapter. */
export class SystemSafetyClock implements SafetyClock {
  now(): number {
    return Date.now();
  }
}

/** Fixed clock for deterministic tests. */
export class FixedSafetyClock implements SafetyClock {
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  /** Advance the fake clock (tests only). */
  advance(ms: number): void {
    this.t += ms;
  }
}

/**
 * Notification port for HITL escalation. Implementations may email, post to
 * Slack, write to a queue, etc. Delivery failures must not block approvals.
 */
export interface ApprovalNotifier {
  /** Notify that an approval needs a human decision. */
  notify(input: {
    approvalId: string;
    traceId: string;
    summary: string;
    risk: 'low' | 'medium' | 'high' | 'critical';
    reason: string;
    expiresAt: number;
  }): Promise<void>;
  /** Notify about a resolution (approval/rejection/expiry). */
  notifyResolved(input: { approvalId: string; status: 'approved' | 'rejected' | 'expired'; decidedBy?: string }): Promise<void>;
}

/** No-op notifier (used when notifications are disabled). */
export class NullNotifier implements ApprovalNotifier {
  async notify(): Promise<void> {
    /* disabled */
  }
  async notifyResolved(): Promise<void> {
    /* disabled */
  }
}

/**
 * Command/test execution port used by verifiers and the sandbox facade.
 * Implementations spawn sandboxed processes; safety only sees the result.
 */
export interface ProcessRunner {
  run(
    command: string,
    opts: {
      timeoutMs: number;
      maxOutputBytes: number;
      cwd?: string;
      env?: Record<string, string>;
      signal?: AbortSignal;
    },
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    killedByPolicy: boolean;
    durationMs: number;
  }>;
}

/** Generic durable key-value port for regression snapshots, policy versions. */
export interface SafetyKvStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  keys(): Promise<string[]>;
  delete(key: string): Promise<boolean>;
}

/** In-memory kv store (tests). */
export class MemorySafetyKvStore implements SafetyKvStore {
  private readonly m = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.m.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.m.set(key, value);
  }
  async keys(): Promise<string[]> {
    return [...this.m.keys()];
  }
  async delete(key: string): Promise<boolean> {
    return this.m.delete(key);
  }
}

/** Human decision feed (quorum collectors poll this). */
export interface HumanDecisionSink {
  /** Record a human's decision on an approval request. */
  submit(input: { approvalId: string; approver: string; approve: boolean; rationale?: string; at: number }): Promise<void>;
}

/**
 * Data-store adapter for right-to-erasure (GDPR art. 17). Each persistent
 * store registers an adapter; the erasure pipeline walks them.
 */
export interface ErasableStore {
  /** Stable store name, e.g. 'episodes'. */
  readonly name: string;
  /** Find record ids containing a subject identifier. */
  locate(subjectId: string): Promise<string[]>;
  /** Purge subject data from one record (returns fields redacted). */
  purge(recordId: string, subjectId: string): Promise<{ purged: boolean; fields: string[] }>;
}

/** Capability descriptor used for risk scoring + policy scoping. */
export interface ActionDescriptor {
  kind: 'tool-call' | 'patch-apply' | 'command' | 'network' | 'policy-update' | 'skill-promote' | 'variant-promote' | 'other';
  name: string;
  params: Record<string, unknown>;
  /** Optional structured context (diff text, target paths...). */
  context?: Record<string, unknown>;
}
