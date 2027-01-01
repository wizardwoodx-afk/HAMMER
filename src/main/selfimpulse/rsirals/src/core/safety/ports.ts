/**
 * Safety-module ports: verifier registry contract, audit log port and
 * approval store port. Implemented by src/safety; consumed by l1–l4 + agent.
 */
import type { Approval, AuditEvent } from '../types/audit.js';
import type { Verifier } from '../agent/ports.js';

/** Audit log port with hash-chain integrity. */
export interface AuditLog {
  /** Append an event; the implementation assigns seq + computes hash/signature. */
  append(event: Omit<AuditEvent, 'seq' | 'hash' | 'signature' | 'prevHash'>): Promise<AuditEvent>;
  /** Read events from a sequence number (inclusive). */
  readFrom(seq: number, limit?: number): Promise<AuditEvent[]>;
  /** Highest sequence (or -1 for empty). */
  latestSeq(): Promise<number>;
  /** Verify the full chain; fail-closed callers treat !ok as fatal. */
  verifyChain(): Promise<{ ok: boolean; error?: string; checked: number }>;
}

/** Approval (HITL) store port. */
export interface ApprovalStore {
  /** Record a new pending approval. */
  create(approval: Approval): Promise<void>;
  /** Get one approval by id. */
  get(approvalId: string): Promise<Approval | null>;
  /** List pending approvals, oldest first. */
  listPending(): Promise<Approval[]>;
  /** Update an approval (decision, resolution metadata). */
  update(approval: Approval): Promise<void>;
  /** Expire overdue pending approvals; returns expired ids. */
  expireOverdue(now: number): Promise<string[]>;
}

/** Verifier registry port: named verifier lookup. */
export interface VerifierRegistry {
  register(verifier: Verifier): void;
  get(id: string): Verifier | undefined;
  /** All registered verifiers that apply to a target kind. */
  forTarget(appliesTo: Verifier['appliesTo']): Verifier[];
  /** Run all applicable verifiers; combined score is the weighted min. */
  verifyAll(
    appliesTo: Verifier['appliesTo'],
    input: { content: string; structured?: Record<string, unknown>; context?: Record<string, unknown> },
  ): Promise<{ score: number; passed: boolean; results: Array<{ id: string; score: number; passed: boolean; message?: string }> }>;
}

/** Static policy check input/output (firewall before tool execution). */
export interface PolicyCheck {
  /** Human-readable rule id, e.g. 'deny-rm-rf'. */
  rule: string;
  /** Evaluate the proposed action; return null when this rule doesn't apply. */
  evaluate(input: {
    kind: 'tool-call' | 'patch-apply' | 'command' | 'network';
    name: string;
    params: Record<string, unknown>;
  }): { applies: boolean; allowed: boolean; reason?: string };
}

/** Input for a policy evaluation. */
export interface PolicyCheckInput {
  kind: 'tool-call' | 'patch-apply' | 'command' | 'network';
  name: string;
  params: Record<string, unknown>;
}

/** Firewall over a rule set; first denying rule wins. */
export class PolicyFirewall {
  private readonly rules: PolicyCheck[] = [];

  constructor(rules: PolicyCheck[] = []) {
    this.rules.push(...rules);
  }

  register(rule: PolicyCheck): void {
    this.rules.push(rule);
  }

  /** Evaluate all applicable rules. */
  check(input: PolicyCheckInput): Array<{ rule: string; allowed: boolean; reason?: string }> {
    const results: Array<{ rule: string; allowed: boolean; reason?: string }> = [];
    for (const rule of this.rules) {
      const r = rule.evaluate(input);
      if (r.applies) results.push({ rule: rule.rule, allowed: r.allowed, reason: r.reason });
    }
    return results;
  }

  /** True when every applicable rule allows the action. */
  allows(input: PolicyCheckInput): boolean {
    return this.check(input).every((r) => r.allowed);
  }
}
