/**
 * Append-only run event log: event types and payloads.
 *
 * The event log is the durable source of truth. Plans, projections, and UI
 * state are derived; history is never rewritten — corrections are appended
 * as new events. Every payload schema is strict: unknown fields are rejected
 * at the boundary and on replay.
 */

import { z } from "zod/v3";
import { RunBudgetSchema, RunStatusSchema } from "./run.js";

export const RUN_EVENT_TYPES = [
  "run.created",
  "run.status-changed",
  "user.message",
  "assistant.message",
  "plan.proposed",
  "plan.validation",
  "plan.revised",
  "plan.approved",
  "plan.rejected",
  "contract.updated",
  "action.proposed",
  "action.validated",
  "action.authorized",
  "action.denied",
  "approval.requested",
  "approval.granted",
  "approval.rejected",
  "approval.expired",
  "approval.consumed",
  "tool.invocation.started",
  "tool.invocation.completed",
  "observation.recorded",
  "step.status",
  "replan.triggered",
  "verification.started",
  "verification.result",
  "artifact.registered",
  "artifact.changed",
  "artifact.verified",
  "budget.threshold",
  "budget.exceeded",
  "loop.detected",
  "run.paused",
  "run.resumed",
  "run.cancel-requested",
  "run.cancelled",
  "run.completed",
  "run.partial",
  "run.blocked",
  "run.failed",
  "run.interrupted",
  "run.reconciled",
  "run.recovery-card",
  "context.compacted",
  "provider.usage",
  "grant.granted",
  "grant.revoked",
  "skill.loaded",
  "security.injection-flagged",
  "capsule.exported",
  "capsule.imported",
] as const;

export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export function isRunEventType(value: unknown): value is RunEventType {
  return typeof value === "string" && (RUN_EVENT_TYPES as readonly string[]).includes(value);
}

const IssueSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    stepId: z.string().optional(),
  })
  .strict();
export type PlanValidationIssue = z.infer<typeof IssueSchema>;

const ResourceTargetJsonSchema = z
  .object({
    kind: z.enum(["file", "directory", "connector-record", "network", "capability"]),
    id: z.string().min(1),
    label: z.string().min(1).optional(),
  })
  .strict();
export type ResourceTargetJson = z.infer<typeof ResourceTargetJsonSchema>;

const VerificationEvidenceSchema = z
  .object({
    kind: z.enum([
      "file-exists",
      "content-hash",
      "json-schema",
      "table-constraints",
      "read-after-write",
      "remote-state",
      "row-count",
      "header-compatibility",
      "parse-ok",
      "human-review",
      "not-independently-verifiable",
    ]),
    detail: z.string().min(1),
    digest: z.string().optional(),
    passed: z.boolean(),
  })
  .strict();
export type VerificationEvidenceJson = z.infer<typeof VerificationEvidenceSchema>;

function def<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).strict();
}

export const EventPayloadSchemas = {
  "run.created": def({
    title: z.string().min(1),
    goal: z.string().min(1),
    budget: RunBudgetSchema,
  }),
  "run.status-changed": def({
    from: RunStatusSchema,
    to: RunStatusSchema,
    reason: z.string().min(1).max(2000).optional(),
  }),
  "user.message": def({
    text: z.string().min(1),
    attachments: z
      .array(
        z
          .object({
            resourceId: z.string().min(1),
            trustClass: z.enum(["user-request", "local-document"]),
            contentHash: z.string().min(1),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  }),
  "assistant.message": def({
    text: z.string().min(1),
    referencesEventIds: z.array(z.string().min(1)).max(200).default([]),
    // The option buttons a question carries. Defaulted, not required: events
    // written before this field existed replay unchanged, and narration lines
    // that are not questions simply carry none.
    options: z.array(z.string().min(1).max(500)).max(10).default([]),
  }),
  "plan.proposed": def({
    revision: z.number().int().nonnegative(),
    planJson: z.string().min(1),
    rationale: z.string().min(1).max(4000),
    schemaVersion: z.number().int().nonnegative(),
  }),
  "plan.validation": def({
    revision: z.number().int().nonnegative(),
    valid: z.boolean(),
    issues: z.array(IssueSchema).max(100),
  }),
  "plan.revised": def({
    revision: z.number().int().nonnegative(),
    createdBy: z.enum(["model", "user", "system"]),
    summary: z.string().min(1).max(4000),
    changedStepIds: z.array(z.string().min(1)).max(100),
  }),
  "plan.approved": def({
    revision: z.number().int().nonnegative(),
    contractJson: z.string().min(1),
    approvedAt: z.string().min(1),
  }),
  "plan.rejected": def({
    revision: z.number().int().nonnegative(),
    feedback: z.string().min(1).max(4000),
  }),
  "contract.updated": def({
    revision: z.number().int().nonnegative(),
    addedRoots: z.array(z.string().min(1)).max(100),
    removedRoots: z.array(z.string().min(1)).max(100),
    addedOperationClasses: z.array(z.string().min(1)).max(50),
    removedOperationClasses: z.array(z.string().min(1)).max(50),
    requiresUserConsent: z.boolean(),
  }),
  "action.proposed": def({
    actionId: z.string().min(1),
    stepId: z.string().min(1),
    toolId: z.string().min(1),
    argsJson: z.string().min(1),
    risk: z.enum(["read", "reversible-write", "external-write", "destructive"]),
    targets: z.array(ResourceTargetJsonSchema).max(20),
    proposalKind: z.enum(["tool_call", "ask_user", "complete", "blocked"]),
  }),
  "action.validated": def({
    actionId: z.string().min(1),
    digest: z.string().min(1),
    normalizedArgsJson: z.string().min(1),
  }),
  "action.authorized": def({
    actionId: z.string().min(1),
    capabilityIds: z.array(z.string().min(1)).max(20),
  }),
  "action.denied": def({
    actionId: z.string().min(1),
    code: z.string().min(1),
    reason: z.string().min(1).max(2000),
  }),
  "approval.requested": def({
    approvalId: z.string().min(1),
    actionId: z.string().min(1),
    digest: z.string().min(1),
    verb: z.string().min(1).max(200),
    targetSummary: z.string().min(1).max(2000),
    contentPreview: z.string().max(20_000).nullable(),
    diffPreview: z.string().max(40_000).nullable(),
    risk: z.enum(["read", "reversible-write", "external-write", "destructive"]),
    reversible: z.boolean(),
    expiresAt: z.string().min(1),
    sourceStepId: z.string().min(1),
    sourceToolId: z.string().min(1),
  }),
  "approval.granted": def({
    approvalId: z.string().min(1),
    actionId: z.string().min(1),
    decidedAt: z.string().min(1),
    rememberScope: z.enum(["none", "this-run", "this-root"]).default("none"),
  }),
  "approval.rejected": def({
    approvalId: z.string().min(1),
    actionId: z.string().min(1),
    decidedAt: z.string().min(1),
    feedback: z.string().max(4000).nullable(),
  }),
  "approval.expired": def({
    approvalId: z.string().min(1),
    actionId: z.string().min(1),
    expiredAt: z.string().min(1),
  }),
  "approval.consumed": def({
    approvalId: z.string().min(1),
    actionId: z.string().min(1),
    invocationId: z.string().min(1),
    consumedAt: z.string().min(1),
  }),
  "tool.invocation.started": def({
    invocationId: z.string().min(1),
    actionId: z.string().min(1),
    toolId: z.string().min(1),
    attempt: z.number().int().positive(),
    idempotencyKey: z.string().min(1),
  }),
  "tool.invocation.completed": def({
    invocationId: z.string().min(1),
    actionId: z.string().min(1),
    toolId: z.string().min(1),
    status: z.enum(["succeeded", "failed", "uncertain"]),
    durationMs: z.number().int().nonnegative(),
    resultDigest: z.string().nullable(),
    outputBytes: z.number().int().nonnegative(),
    errorCode: z.string().min(1).nullable(),
  }),
  "observation.recorded": def({
    invocationId: z.string().min(1),
    actionId: z.string().min(1),
    trustClass: z.enum(["tool-observation"]),
    summary: z.string().min(1).max(8000),
    truncated: z.boolean(),
    evidenceDigests: z.array(z.string().min(1)).max(50),
  }),
  "step.status": def({
    stepId: z.string().min(1),
    from: z.enum([
      "planned",
      "ready",
      "running",
      "waiting",
      "verified",
      "failed",
      "skipped",
    ]),
    to: z.enum([
      "planned",
      "ready",
      "running",
      "waiting",
      "verified",
      "failed",
      "skipped",
    ]),
    reason: z.string().max(2000).optional(),
  }),
  "replan.triggered": def({
    reason: z.string().min(1).max(2000),
    reasonCode: z.enum([
      "failed-precondition",
      "invalidated-assumption",
      "changed-user-instruction",
      "missing-tool",
      "repeated-tool-failure",
      "verification-failure",
      "user-request",
    ]),
    newRevision: z.number().int().nonnegative().nullable(),
  }),
  "verification.started": def({
    stepId: z.string().min(1),
    checkCount: z.number().int().nonnegative(),
  }),
  "verification.result": def({
    stepId: z.string().min(1),
    passed: z.boolean(),
    evidence: z.array(VerificationEvidenceSchema).max(50),
    message: z.string().min(1).max(4000),
  }),
  "artifact.registered": def({
    artifactId: z.string().min(1),
    runId: z.string().min(1),
    stepId: z.string().min(1),
    pathOrUri: z.string().min(1),
    contentHash: z.string().min(1),
    mimeType: z.string().min(1),
    provenanceEventId: z.string().min(1),
    bytes: z.number().int().nonnegative(),
  }),
  "artifact.changed": def({
    artifactId: z.string().min(1),
    expectedHash: z.string().min(1),
    observedHash: z.string().min(1),
    detection: z.enum(["re-read", "user-edit", "external-mtime", "verification"]),
  }),
  "artifact.verified": def({
    artifactId: z.string().min(1),
    checks: z.array(VerificationEvidenceSchema).max(50),
    allPassed: z.boolean(),
  }),
  "budget.threshold": def({
    resource: z.enum(["toolCalls", "modelCalls", "wallTime", "outputBytes", "costMicros"]),
    fraction: z.number(),
    current: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
  }),
  "budget.exceeded": def({
    resource: z.enum(["toolCalls", "modelCalls", "wallTime", "outputBytes", "costMicros"]),
    current: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
  }),
  "loop.detected": def({
    fingerprint: z.string().min(1),
    occurrences: z.number().int().positive(),
    toolId: z.string().min(1),
    lastErrorClass: z.string().min(1),
  }),
  "run.paused": def({
    reason: z.enum(["user", "approval-required", "user-input", "budget", "reconciling"]),
  }),
  "run.resumed": def({
    by: z.enum(["user", "system"]),
  }),
  "run.cancel-requested": def({
    requestedBy: z.enum(["user", "system", "budget"]),
    note: z.string().max(2000).nullable(),
  }),
  "run.cancelled": def({
    completedStepIds: z.array(z.string().min(1)).max(200),
    verifiedArtifactIds: z.array(z.string().min(1)).max(200),
    note: z.string().max(2000).nullable(),
  }),
  "run.completed": def({
    summary: z.string().min(1).max(8000),
    completionChecks: z.array(VerificationEvidenceSchema).max(50),
    artifactIds: z.array(z.string().min(1)).max(200),
  }),
  "run.partial": def({
    summary: z.string().min(1).max(8000),
    unmetCriteria: z.array(z.string().min(1)).max(100),
    verifiedArtifactIds: z.array(z.string().min(1)).max(200),
  }),
  "run.blocked": def({
    code: z.string().min(1),
    reason: z.string().min(1).max(4000),
    needs: z.array(z.enum(["user-input", "approval", "new-grant", "credentials", "tool-support"])).max(10),
  }),
  "run.failed": def({
    code: z.string().min(1),
    userSafeMessage: z.string().min(1).max(4000),
  }),
  "run.interrupted": def({
    detectedAt: z.string().min(1),
    runningInvocationIds: z.array(z.string().min(1)).max(50),
  }),
  "run.reconciled": def({
    results: z
      .array(
        z
          .object({
            actionId: z.string().min(1),
            outcome: z.enum(["succeeded", "failed", "needs-user-review", "no-side-effect"]),
            detail: z.string().min(1).max(2000),
          })
          .strict(),
      )
      .max(100),
  }),
  "run.recovery-card": def({
    actionId: z.string().min(1),
    kind: z.enum(["uncertain-remote", "conflict-local", "stale-approval", "interrupted-tool"]),
    detail: z.string().min(1).max(4000),
    options: z.array(z.enum(["retry", "abandon", "reconcile", "ask-user", "view-diff"])).max(10),
  }),
  "context.compacted": def({
    fromSeq: z.number().int().nonnegative(),
    toSeq: z.number().int().nonnegative(),
    tokenBefore: z.number().int().nonnegative(),
    tokenAfter: z.number().int().nonnegative(),
    summaryDigest: z.string().min(1),
    preservedSourceIds: z.array(z.string().min(1)).max(500),
  }),
  "provider.usage": def({
    provider: z.string().min(1),
    model: z.string().min(1),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    estimatedCostMicros: z.number().int().nonnegative().nullable(),
    durationMs: z.number().int().nonnegative(),
    purpose: z.enum(["plan", "next-action", "summarize", "review"]),
  }),
  "grant.granted": def({
    grantId: z.string().min(1),
    canonicalRoot: z.string().min(1),
    label: z.string().min(1),
    operations: z.array(z.string().min(1)).max(20),
  }),
  "grant.revoked": def({
    grantId: z.string().min(1),
    canonicalRoot: z.string().min(1),
    revokedAt: z.string().min(1),
  }),
  "skill.loaded": def({
    skillId: z.string().min(1),
    name: z.string().min(1),
    contentHash: z.string().min(1),
    source: z.enum(["builtin", "user", "imported"]),
    trustNote: z.string().min(1).max(1000),
  }),
  "security.injection-flagged": def({
    contextItemId: z.string().min(1),
    source: z.enum(["local-document", "web-content", "tool-observation", "installed-skill"]),
    pattern: z.string().min(1).max(200),
    actionTaken: z.enum(["labeled", "excluded", "policy-note"]),
  }),
  "capsule.exported": def({
    capsuleId: z.string().min(1),
    entryCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    outputPath: z.string().min(1),
    redactionLevel: z.string().min(1),
  }),
  "capsule.imported": def({
    capsuleId: z.string().min(1),
    importedRunId: z.string().min(1),
    entryCount: z.number().int().nonnegative(),
    warnings: z.array(z.string().min(1)).max(50),
  }),
} satisfies Record<RunEventType, z.ZodTypeAny>;

export type EventPayloadOf<T extends RunEventType> = z.infer<(typeof EventPayloadSchemas)[T]>;

export type AnyEventPayload = { [K in RunEventType]: EventPayloadOf<K> }[RunEventType];

export type RunEventEnvelope<T extends RunEventType = RunEventType> = {
  readonly eventId: string;
  readonly runId: string;
  readonly seq: number;
  readonly type: T;
  readonly schemaVersion: number;
  readonly recordedAt: string;
  readonly payload: EventPayloadOf<T>;
};

export const EventEnvelopeSchema = z
  .object({
    eventId: z.string().min(1),
    runId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    type: z.enum(RUN_EVENT_TYPES),
    schemaVersion: z.number().int().nonnegative(),
    recordedAt: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();
export type EventEnvelopeJson = z.infer<typeof EventEnvelopeSchema>;

export const CURRENT_EVENT_SCHEMA_VERSION = 1;

export function parseEventPayload<T extends RunEventType>(
  type: T,
  raw: unknown,
): EventPayloadOf<T> {
  const schema = EventPayloadSchemas[type];
  return schema.parse(raw) as EventPayloadOf<T>;
}

export function safeParseEventPayload<T extends RunEventType>(
  type: T,
  raw: unknown,
): { ok: true; value: EventPayloadOf<T> } | { ok: false; issues: string[] } {
  const result = EventPayloadSchemas[type].safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data as EventPayloadOf<T> };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
  };
}

/** Ordered status timeline projection for a step, derived from events. */
export const STEP_STATUS_VALUES = [
  "planned",
  "ready",
  "running",
  "waiting",
  "verified",
  "failed",
  "skipped",
] as const;
export type StepStatus = (typeof STEP_STATUS_VALUES)[number];

export const STEP_STATUS_TRANSITIONS: Readonly<Record<StepStatus, readonly StepStatus[]>> = {
  planned: ["ready", "skipped", "failed"],
  ready: ["running", "skipped", "waiting"],
  running: ["waiting", "verified", "failed", "ready"],
  waiting: ["ready", "running", "skipped", "failed"],
  verified: [],
  failed: ["ready", "skipped"],
  skipped: [],
};

export function canTransitionStep(from: StepStatus, to: StepStatus): boolean {
  return STEP_STATUS_TRANSITIONS[from].includes(to);
}
