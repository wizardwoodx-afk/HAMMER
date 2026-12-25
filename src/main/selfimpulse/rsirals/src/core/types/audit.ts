/**
 * Audit event + HITL approval types (safety).
 * AuditEvents form a hash-chained, append-only log of every consequential
 * action; Approvals capture human-in-the-loop decisions for high-risk ops.
 */
import { z } from 'zod';

/** Categories of auditable events. */
export const AuditKindSchema = z.enum([
  'tool-call',
  'patch-apply',
  'policy-update',
  'skill-promote',
  'skill-evict',
  'approval-request',
  'approval-decision',
  'policy-violation',
  'config-change',
  'variant-promote',
  'sandbox-exec',
  'system-error',
]);
export type AuditKind = z.infer<typeof AuditKindSchema>;

/** Severity drives retention and review priority. */
export const AuditSeveritySchema = z.enum(['info', 'notice', 'warning', 'critical']);
export type AuditSeverity = z.infer<typeof AuditSeveritySchema>;

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  seq: z.number().int().nonnegative(),
  kind: AuditKindSchema,
  severity: AuditSeveritySchema,
  traceId: z.string().min(1),
  /** Who/what performed the action. */
  actor: z.object({
    type: z.enum(['agent', 'human', 'system']),
    id: z.string().min(1),
  }),
  /** What happened (kind-specific structured payload). */
  action: z.object({
    name: z.string().min(1),
    target: z.string().optional(),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  outcome: z.enum(['success', 'failure', 'denied', 'pending']),
  timestamp: z.number().int().nonnegative(),
  /** Chained hash: sha256(prevHash + canonical(event minus hash/signature)). */
  hash: z.string().length(64),
  /** HMAC signature over hash (tamper evidence at rest). */
  signature: z.string().length(64),
  /** Previous event hash in the chain (genesis = 'GENESIS'). */
  prevHash: z.string().length(64),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

/** Pending human decision on a high-risk action. */
export const ApprovalSchema = z.object({
  id: z.string().min(1),
  traceId: z.string().min(1),
  /** What needs approving. */
  subject: z.object({
    kind: z.enum(['tool-call', 'patch-apply', 'policy-update', 'variant-promote', 'skill-promote', 'other']),
    refId: z.string().min(1),
    summary: z.string().max(2000),
    risk: z.enum(['low', 'medium', 'high', 'critical']),
  }),
  /** Why HITL was triggered. */
  reason: z.string().min(1).max(2000),
  status: z.enum(['pending', 'approved', 'rejected', 'expired']),
  requestedAt: z.number().int().nonnegative(),
  /** Auto-expiry deadline. */
  expiresAt: z.number().int().nonnegative(),
  resolvedAt: z.number().int().nonnegative().optional(),
  decidedBy: z.string().optional(),
  /** Rationale captured from the human. */
  rationale: z.string().max(4000).optional(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

/** Convenience constructors used by the safety module. */
export function makeApproval(input: {
  id: string;
  traceId: string;
  subject: Approval['subject'];
  reason: string;
  now: number;
  timeoutMs: number;
}): Approval {
  return ApprovalSchema.parse({
    id: input.id,
    traceId: input.traceId,
    subject: input.subject,
    reason: input.reason,
    status: 'pending',
    requestedAt: input.now,
    expiresAt: input.now + input.timeoutMs,
  });
}
