/**
 * Structured audit event taxonomy: typed builders guaranteeing every event
 * answers who (actor), what (action+target+params), when (timestamp), why
 * (reason) with full context. Prevents ad-hoc events with missing context.
 */
import { randomHex } from '../../core/utils/index.js';
import type { AuditEventInput } from './audit-log.js';
import type { AuditKind, AuditSeverity } from '../../core/types/index.js';

export interface ActorRef {
  type: 'agent' | 'human' | 'system';
  id: string;
}

export interface EventBuilderBase {
  traceId: string;
  actor: ActorRef;
  now: number;
  /** Why the action happened (prompt ref, policy id, human instruction). */
  reason?: string;
}

/** Required-context check — events without a reason for warning+ severity are rejected. */
function requireReason(base: EventBuilderBase, severity: AuditSeverity): string {
  const reason = base.reason ?? '';
  if ((severity === 'warning' || severity === 'critical') && reason.trim().length === 0) {
    throw new Error(`audit event kind requires a reason at severity '${severity}'`);
  }
  return reason;
}

/** Build a tool-call event with full parameter context. */
export function toolCallEvent(base: EventBuilderBase, input: {
  tool: string; params: Record<string, unknown>; outcome: 'success' | 'failure' | 'denied'; durationMs?: number;
}): AuditEventInput {
  const severity: AuditSeverity = input.outcome === 'denied' ? 'warning' : input.outcome === 'failure' ? 'notice' : 'info';
  return {
    id: `evt-${randomHex(8)}`,
    kind: 'tool-call' as AuditKind,
    severity,
    traceId: base.traceId,
    actor: base.actor,
    action: { name: input.tool, params: input.params },
    outcome: input.outcome,
    timestamp: base.now,
    reason: base.reason,
    context: { durationMs: input.durationMs },
  };
}

/** Build a policy-violation event (always ≥warning, requires reason). */
export function policyViolationEvent(base: EventBuilderBase, input: {
  rule: string; kind: string; name: string; params: Record<string, unknown>;
}): AuditEventInput {
  return {
    id: `evt-${randomHex(8)}`,
    kind: 'policy-violation',
    severity: 'warning',
    traceId: base.traceId,
    actor: base.actor,
    action: { name: input.name, params: input.params },
    outcome: 'denied',
    timestamp: base.now,
    reason: requireReason(base, 'warning'),
    context: { rule: input.rule, actionKind: input.kind },
  };
}

/** Build an approval lifecycle event. */
export function approvalEvent(base: EventBuilderBase, input: {
  phase: 'requested' | 'decided' | 'expired';
  approvalId: string;
  subjectKind: string;
  risk: string;
  decidedBy?: string;
  decision?: 'approved' | 'rejected';
}): AuditEventInput {
  const kind: AuditKind = input.phase === 'requested' ? 'approval-request' : 'approval-decision';
  const severity: AuditSeverity = input.risk === 'critical' ? 'critical' : input.risk === 'high' ? 'warning' : 'notice';
  return {
    id: `evt-${randomHex(8)}`,
    kind,
    severity,
    traceId: base.traceId,
    actor: input.decidedBy ? { type: 'human', id: input.decidedBy } : base.actor,
    action: { name: `approval.${input.phase}`, target: input.approvalId, params: { subjectKind: input.subjectKind, risk: input.risk, decision: input.decision } },
    outcome: input.phase === 'requested' ? 'pending' : input.decision === 'approved' ? 'success' : input.decision === 'rejected' ? 'denied' : 'failure',
    timestamp: base.now,
    reason: requireReason(base, severity),
    context: { approvalId: input.approvalId },
  };
}

/** Build a sandbox execution event. */
export function sandboxExecEvent(base: EventBuilderBase, input: {
  command: string; exitCode: number; timedOut: boolean; killedByPolicy: boolean; durationMs: number;
}): AuditEventInput {
  const outcome = input.killedByPolicy ? 'denied' : input.exitCode === 0 && !input.timedOut ? 'success' : 'failure';
  return {
    id: `evt-${randomHex(8)}`,
    kind: 'sandbox-exec',
    severity: input.killedByPolicy ? 'critical' : 'info',
    traceId: base.traceId,
    actor: base.actor,
    action: { name: 'sandbox.run', params: { command: input.command.slice(0, 500) } },
    outcome,
    timestamp: base.now,
    reason: base.reason,
    context: { exitCode: input.exitCode, timedOut: input.timedOut, killedByPolicy: input.killedByPolicy, durationMs: input.durationMs },
  };
}

/** Build a config-change / policy-update event with before/after hashes. */
export function configChangeEvent(base: EventBuilderBase, input: {
  target: string; beforeHash: string; afterHash: string; approvedBy?: string;
}): AuditEventInput {
  return {
    id: `evt-${randomHex(8)}`,
    kind: input.target.startsWith('policy') ? 'policy-update' : 'config-change',
    severity: 'warning',
    traceId: base.traceId,
    actor: base.actor,
    action: { name: 'config.change', target: input.target, params: { beforeHash: input.beforeHash, afterHash: input.afterHash } },
    outcome: 'success',
    timestamp: base.now,
    reason: requireReason(base, 'warning'),
    context: { approvedBy: input.approvedBy },
  };
}

/** Build a system-error event. */
export function systemErrorEvent(base: EventBuilderBase, input: {
  component: string; error: { name: string; code: string; message: string }; fatal: boolean;
}): AuditEventInput {
  return {
    id: `evt-${randomHex(8)}`,
    kind: 'system-error',
    severity: input.fatal ? 'critical' : 'warning',
    traceId: base.traceId,
    actor: { type: 'system', id: input.component },
    action: { name: 'system.error', params: { error: input.error } },
    outcome: 'failure',
    timestamp: base.now,
    reason: requireReason(base, input.fatal ? 'critical' : 'warning'),
    context: { fatal: input.fatal },
  };
}
