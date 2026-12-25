/**
 * The event catalog — every state mutation in the engine is one of these
 * typed, hash-chained events (Spec §5.3 U3: event sourcing with exact
 * replay; Spec §3.4 F4: the log doubles as the tamper-evident audit trail).
 *
 * Design:
 * - `EventType` — string literal union of all event names (`domain.verb`).
 * - `EventPayloadMap` — maps each name to its payload TYPE (compile-time).
 * - `EVENT_SCHEMAS` — maps each name to its payload ZOD schema (runtime).
 * - `EventOf<T>` — envelope generic for consumers: `RunEvent<"step.outcome">`.
 * - `EVENT_CATALOG` — display metadata (category, severity, color token) for
 *   the trace console and timeline UI.
 */

import { z } from "zod";
import type { ZodType } from "zod";

// ---------------------------------------------------------------------------
// Reused payload fragments
// ---------------------------------------------------------------------------

const Digest16 = z.string().min(8).max(64);
const Iso = z.string().min(10);

/** Common envelope fields. `hash` covers `prevHash + seq + type + payloadDigest`. */
export interface EventEnvelope {
  id: string;
  seq: number;
  runId: string;
  type: string;
  at: string;
  prevHash: string | null;
  hash: string;
  payload: unknown;
}

// ---------------------------------------------------------------------------
// Payload schemas by domain
// ---------------------------------------------------------------------------

export const RunStartedPayload = z.object({
  goal: z.string(),
  config: z.record(z.string(), z.unknown()),
  workspaceRoot: z.string(),
  principal: z.string(),
});
export const RunStatusChangedPayload = z.object({
  from: z.string(),
  to: z.string(),
  reason: z.string().optional(),
});
export const RunPausedPayload = z.object({ reason: z.string() });
export const RunResumedPayload = z.object({ atEventSeq: z.number().int() });
export const RunInterruptedPayload = z.object({ reason: z.string() });
export const RunCompletedPayload = z.object({
  answer: z.string(),
  steps: z.object({ total: z.number(), done: z.number(), failed: z.number(), skipped: z.number() }),
  costUsd: z.number(),
  tokens: z.object({ input: z.number(), output: z.number(), cached: z.number() }),
  grade: z.object({ passed: z.boolean(), score: z.number() }).optional(),
});
export const RunFailedPayload = z.object({
  code: z.string(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const PlanDepthSelectedPayload = z.object({
  depth: z.enum(["fast", "deep"]),
  reason: z.string(),
  heuristics: z.record(z.string(), z.unknown()).default({}),
});
export const PlanProposedPayload = z.object({
  plan: z.record(z.string(), z.unknown()),
  planDigest: Digest16,
  modelUsed: z.string(),
  durationMs: z.number(),
});
export const PlanValidationFailedPayload = z.object({
  errors: z.array(z.object({ code: z.string(), message: z.string(), path: z.string().optional() })),
});
export const PlanApprovedPayload = z.object({
  by: z.string(),
  editsDigest: Digest16.optional(),
  autoApproved: z.boolean().default(false),
});
export const PlanRejectedPayload = z.object({ feedback: z.string() });
export const PlanReplannedPayload = z.object({
  delta: z.record(z.string(), z.unknown()),
  trigger: z.string(),
  reflection: z.string(),
});
export const PlanStaleDetectedPayload = z.object({
  executedSincePlan: z.number(),
  threshold: z.number(),
});

export const StepReadyPayload = z.object({ stepIds: z.array(z.string()) });
export const StepDispatchedPayload = z.object({
  stepId: z.string(),
  attempt: z.number().int(),
  tool: z.string(),
  boundArgsDigest: Digest16,
});
export const StepBindingResolvedPayload = z.object({
  stepId: z.string(),
  bindings: z.array(z.object({ ref: z.string(), resolvedTo: z.string().optional(), status: z.enum(["bound", "missing"]) })),
});
export const StepToolInvokedPayload = z.object({
  stepId: z.string(),
  tool: z.string(),
  argsDigest: Digest16,
  attempt: z.number().int(),
});
export const StepObservationPayload = z.object({
  stepId: z.string(),
  tool: z.string(),
  ok: z.boolean(),
  digest: z.string(),
  resultRef: z.string().nullable(),
  durationMs: z.number(),
  truncated: z.boolean().default(false),
});
export const StepChecksEvaluatedPayload = z.object({
  stepId: z.string(),
  results: z.array(
    z.object({
      checkId: z.string(),
      kind: z.string(),
      passed: z.boolean(),
      strict: z.boolean(),
      detail: z.string().optional(),
    }),
  ),
  allPassed: z.boolean(),
});
export const StepOutcomePayload = z.object({
  stepId: z.string(),
  status: z.enum(["done", "failed", "skipped"]),
  attempts: z.number().int(),
  error: z.string().optional(),
  durationMs: z.number().optional(),
});
export const StepRetryPlannedPayload = z.object({
  stepId: z.string(),
  nextAttempt: z.number().int(),
  reason: z.string(),
});
export const StepAwaitingApprovalPayload = z.object({
  stepId: z.string(),
  riskLevel: z.string(),
});

export const TodoUpdatedPayload = z.object({
  path: z.string(),
  contentDigest: Digest16,
  lines: z.number().int(),
  trigger: z.enum(["planner", "executor", "user", "restore"]),
});

export const PermissionRequestedPayload = z.object({
  questionId: z.string(),
  tool: z.string(),
  riskLevel: z.string(),
  consequence: z.string(),
  argsDigest: Digest16,
  options: z.array(z.string()),
});
export const PermissionRespondedPayload = z.object({
  questionId: z.string(),
  choice: z.string(),
  at: Iso,
});
export const PermissionAutoPayload = z.object({
  tool: z.string(),
  mode: z.string(),
  ruleId: z.string().optional(),
  reason: z.string(),
});
export const PermissionDeniedPayload = z.object({
  tool: z.string(),
  reason: z.string(),
  code: z.string(),
});

export const ToolInvokedPayload = z.object({
  tool: z.string(),
  stepId: z.string().optional(),
  attempt: z.number().int().default(1),
  readOnly: z.boolean().default(false),
});
export const ToolSucceededPayload = z.object({
  tool: z.string(),
  stepId: z.string().optional(),
  durationMs: z.number(),
  digest: z.string(),
  resultRef: z.string().nullable(),
});
export const ToolFailedPayload = z.object({
  tool: z.string(),
  stepId: z.string().optional(),
  code: z.string(),
  message: z.string(),
  attempt: z.number().int(),
  willRetry: z.boolean().default(false),
});
export const ToolDeniedPayload = z.object({
  tool: z.string(),
  stepId: z.string().optional(),
  reason: z.string(),
});

export const ModelCallStartedPayload = z.object({
  callId: z.string(),
  modelClass: z.string(),
  task: z.string(),
  model: z.string(),
  provider: z.string(),
  cacheGroup: z.string().optional(),
});
export const ModelCallCompletedPayload = z.object({
  callId: z.string(),
  model: z.string(),
  provider: z.string(),
  attempts: z.number().int(),
  durationMs: z.number(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cachedInputTokens: z.number().int(),
  costUsd: z.number(),
  warnings: z.array(z.string()).default([]),
  promptDigest: Digest16,
});
export const ModelCallFailedPayload = z.object({
  callId: z.string(),
  kind: z.string(),
  message: z.string(),
  attempts: z.number().int(),
});

export const ContextAssembledPayload = z.object({
  tokens: z.number().int(),
  sections: z.array(z.object({ name: z.string(), tokens: z.number().int() })),
  cacheGroup: z.string().optional(),
  promptDigest: Digest16,
});
export const ContextCompactedPayload = z.object({
  summaryDigest: Digest16,
  cutoffEventSeq: z.number().int(),
  keptEvents: z.number().int(),
  savedTokensEstimate: z.number().int(),
});
export const ContextBudgetWarningPayload = z.object({
  ratio: z.number(),
  spentTokens: z.number().int(),
  maxTokens: z.number().int(),
});

export const MemoryRecordedPayload = z.object({
  recordId: z.string(),
  kind: z.string(),
  scope: z.string(),
  contentDigest: Digest16,
});
export const MemoryRetrievedPayload = z.object({
  queryDigest: Digest16,
  topK: z.number().int(),
  returned: z.number().int(),
});

export const SkillMatchedPayload = z.object({ skill: z.string(), score: z.number() });
export const SkillLoadedPayload = z.object({ skill: z.string(), bytes: z.number().int() });
export const SkillProposedPayload = z.object({
  skill: z.string(),
  provenance: z.record(z.string(), z.unknown()),
});
export const SkillApprovedPayload = z.object({ skill: z.string(), by: z.string() });
export const SkillRejectedPayload = z.object({ skill: z.string(), reason: z.string() });

export const VerifierInnerPayload = z.object({
  stepId: z.string(),
  passed: z.boolean(),
  failures: z.array(z.string()).default([]),
});
export const VerifierOuterGradePayload = z.object({
  passed: z.boolean(),
  score: z.number(),
  notes: z.string(),
  evidence: z.array(z.string()).default([]),
  repairAttempted: z.boolean().default(false),
});
export const VerifierMetaFoundPayload = z.object({
  clusterId: z.string(),
  pattern: z.string(),
  occurrences: z.number().int(),
  proposal: z.string(),
  proposalKind: z.enum(["check", "skill", "policy", "eval"]),
});

export const EconomicsBudgetExceededPayload = z.object({
  spentUsd: z.number(),
  maxCostUsd: z.number(),
  spentTokens: z.number(),
  maxTokens: z.number(),
});
export const EconomicsDegradedPayload = z.object({
  action: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  reason: z.string(),
});
export const EconomicsCacheRatioPayload = z.object({
  cached: z.number().int(),
  total: z.number().int(),
  ratio: z.number(),
});

export const InjectionSuspectedPayload = z.object({
  source: z.string(),
  score: z.number(),
  excerptDigest: Digest16,
  markers: z.array(z.string()).default([]),
});
export const RedactionAppliedPayload = z.object({
  count: z.number().int(),
  placeholders: z.array(z.string()).default([]),
  surface: z.string(),
});
export const PolicyEvaluatedPayload = z.object({
  decision: z.string(),
  ruleId: z.string().optional(),
  tool: z.string(),
  durationMs: z.number().default(0),
});

export const CheckpointCreatedPayload = z.object({
  checkpointId: z.string(),
  stepId: z.string(),
  files: z.number().int(),
  storeRef: z.string(),
  label: z.string(),
});
export const CheckpointRestoredPayload = z.object({
  checkpointId: z.string(),
  filesRestored: z.number().int(),
});

export const NoteAppendedPayload = z.object({
  source: z.enum(["user", "agent", "system"]),
  textDigest: Digest16,
  note: z.string().optional(),
});

export const ErrorRaisedPayload = z.object({
  code: z.string(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  surface: z.string().optional(),
});

export const ReplayStartedPayload = z.object({ fromEventSeq: z.number().int() });
export const ReplayCompletedPayload = z.object({
  eventsReplayed: z.number().int(),
  integrity: z.boolean(),
});

export const AuditAnchorPayload = z.object({
  kind: z.string(),
  subject: z.string().optional(),
  note: z.string().optional(),
});

// ---------------------------------------------------------------------------
// The catalog: name → schema + metadata
// ---------------------------------------------------------------------------

export interface EventMeta {
  category:
    | "run" | "plan" | "step" | "todo" | "permission" | "tool"
    | "model" | "context" | "memory" | "skill" | "verifier"
    | "economics" | "governance" | "checkpoint" | "note" | "error" | "replay" | "audit";
  severity: "info" | "warn" | "error";
}

const EVENT_SPEC = {
  "run.started": { schema: RunStartedPayload, meta: { category: "run", severity: "info" } },
  "run.status_changed": { schema: RunStatusChangedPayload, meta: { category: "run", severity: "info" } },
  "run.paused": { schema: RunPausedPayload, meta: { category: "run", severity: "warn" } },
  "run.resumed": { schema: RunResumedPayload, meta: { category: "run", severity: "info" } },
  "run.interrupted": { schema: RunInterruptedPayload, meta: { category: "run", severity: "warn" } },
  "run.completed": { schema: RunCompletedPayload, meta: { category: "run", severity: "info" } },
  "run.failed": { schema: RunFailedPayload, meta: { category: "run", severity: "error" } },
  "plan.depth_selected": { schema: PlanDepthSelectedPayload, meta: { category: "plan", severity: "info" } },
  "plan.proposed": { schema: PlanProposedPayload, meta: { category: "plan", severity: "info" } },
  "plan.validation_failed": { schema: PlanValidationFailedPayload, meta: { category: "plan", severity: "error" } },
  "plan.approved": { schema: PlanApprovedPayload, meta: { category: "plan", severity: "info" } },
  "plan.rejected": { schema: PlanRejectedPayload, meta: { category: "plan", severity: "warn" } },
  "plan.replanned": { schema: PlanReplannedPayload, meta: { category: "plan", severity: "warn" } },
  "plan.stale_detected": { schema: PlanStaleDetectedPayload, meta: { category: "plan", severity: "warn" } },
  "step.ready": { schema: StepReadyPayload, meta: { category: "step", severity: "info" } },
  "step.dispatched": { schema: StepDispatchedPayload, meta: { category: "step", severity: "info" } },
  "step.binding_resolved": { schema: StepBindingResolvedPayload, meta: { category: "step", severity: "info" } },
  "step.tool_invoked": { schema: StepToolInvokedPayload, meta: { category: "step", severity: "info" } },
  "step.observation": { schema: StepObservationPayload, meta: { category: "step", severity: "info" } },
  "step.checks_evaluated": { schema: StepChecksEvaluatedPayload, meta: { category: "step", severity: "info" } },
  "step.outcome": { schema: StepOutcomePayload, meta: { category: "step", severity: "info" } },
  "step.retry_planned": { schema: StepRetryPlannedPayload, meta: { category: "step", severity: "warn" } },
  "step.awaiting_approval": { schema: StepAwaitingApprovalPayload, meta: { category: "step", severity: "warn" } },
  "todo.updated": { schema: TodoUpdatedPayload, meta: { category: "todo", severity: "info" } },
  "permission.requested": { schema: PermissionRequestedPayload, meta: { category: "permission", severity: "warn" } },
  "permission.responded": { schema: PermissionRespondedPayload, meta: { category: "permission", severity: "info" } },
  "permission.auto": { schema: PermissionAutoPayload, meta: { category: "permission", severity: "info" } },
  "permission.denied": { schema: PermissionDeniedPayload, meta: { category: "permission", severity: "warn" } },
  "tool.invoked": { schema: ToolInvokedPayload, meta: { category: "tool", severity: "info" } },
  "tool.succeeded": { schema: ToolSucceededPayload, meta: { category: "tool", severity: "info" } },
  "tool.failed": { schema: ToolFailedPayload, meta: { category: "tool", severity: "error" } },
  "tool.denied": { schema: ToolDeniedPayload, meta: { category: "tool", severity: "warn" } },
  "model.call_started": { schema: ModelCallStartedPayload, meta: { category: "model", severity: "info" } },
  "model.call_completed": { schema: ModelCallCompletedPayload, meta: { category: "model", severity: "info" } },
  "model.call_failed": { schema: ModelCallFailedPayload, meta: { category: "model", severity: "error" } },
  "context.assembled": { schema: ContextAssembledPayload, meta: { category: "context", severity: "info" } },
  "context.compacted": { schema: ContextCompactedPayload, meta: { category: "context", severity: "info" } },
  "context.budget_warning": { schema: ContextBudgetWarningPayload, meta: { category: "context", severity: "warn" } },
  "memory.recorded": { schema: MemoryRecordedPayload, meta: { category: "memory", severity: "info" } },
  "memory.retrieved": { schema: MemoryRetrievedPayload, meta: { category: "memory", severity: "info" } },
  "skill.matched": { schema: SkillMatchedPayload, meta: { category: "skill", severity: "info" } },
  "skill.loaded": { schema: SkillLoadedPayload, meta: { category: "skill", severity: "info" } },
  "skill.proposed": { schema: SkillProposedPayload, meta: { category: "skill", severity: "info" } },
  "skill.approved": { schema: SkillApprovedPayload, meta: { category: "skill", severity: "info" } },
  "skill.rejected": { schema: SkillRejectedPayload, meta: { category: "skill", severity: "warn" } },
  "verifier.inner": { schema: VerifierInnerPayload, meta: { category: "verifier", severity: "info" } },
  "verifier.outer.grade": { schema: VerifierOuterGradePayload, meta: { category: "verifier", severity: "info" } },
  "verifier.meta.found": { schema: VerifierMetaFoundPayload, meta: { category: "verifier", severity: "info" } },
  "economics.budget_exceeded": { schema: EconomicsBudgetExceededPayload, meta: { category: "economics", severity: "error" } },
  "economics.degraded": { schema: EconomicsDegradedPayload, meta: { category: "economics", severity: "warn" } },
  "economics.cache_ratio": { schema: EconomicsCacheRatioPayload, meta: { category: "economics", severity: "info" } },
  "injection.suspected": { schema: InjectionSuspectedPayload, meta: { category: "governance", severity: "warn" } },
  "redaction.applied": { schema: RedactionAppliedPayload, meta: { category: "governance", severity: "info" } },
  "policy.evaluated": { schema: PolicyEvaluatedPayload, meta: { category: "governance", severity: "info" } },
  "checkpoint.created": { schema: CheckpointCreatedPayload, meta: { category: "checkpoint", severity: "info" } },
  "checkpoint.restored": { schema: CheckpointRestoredPayload, meta: { category: "checkpoint", severity: "info" } },
  "note.appended": { schema: NoteAppendedPayload, meta: { category: "note", severity: "info" } },
  "error.raised": { schema: ErrorRaisedPayload, meta: { category: "error", severity: "error" } },
  "replay.started": { schema: ReplayStartedPayload, meta: { category: "replay", severity: "info" } },
  "replay.completed": { schema: ReplayCompletedPayload, meta: { category: "replay", severity: "info" } },
  "audit.anchor": { schema: AuditAnchorPayload, meta: { category: "audit", severity: "info" } },
} satisfies Record<string, { schema: ZodType<unknown>; meta: EventMeta }>;

/** All event names. */
export type EventType = keyof typeof EVENT_SPEC & string;

/** Typed view for runtime lookups by arbitrary strings. */
const EVENT_SPEC_INDEX: Readonly<Record<EventType, { schema: ZodType<unknown>; meta: EventMeta }>> =
  EVENT_SPEC;

/** Compile-time map: event name → payload type. */
export type EventPayloadMap = {
  "run.started": z.infer<typeof RunStartedPayload>;
  "run.status_changed": z.infer<typeof RunStatusChangedPayload>;
  "run.paused": z.infer<typeof RunPausedPayload>;
  "run.resumed": z.infer<typeof RunResumedPayload>;
  "run.interrupted": z.infer<typeof RunInterruptedPayload>;
  "run.completed": z.infer<typeof RunCompletedPayload>;
  "run.failed": z.infer<typeof RunFailedPayload>;
  "plan.depth_selected": z.infer<typeof PlanDepthSelectedPayload>;
  "plan.proposed": z.infer<typeof PlanProposedPayload>;
  "plan.validation_failed": z.infer<typeof PlanValidationFailedPayload>;
  "plan.approved": z.infer<typeof PlanApprovedPayload>;
  "plan.rejected": z.infer<typeof PlanRejectedPayload>;
  "plan.replanned": z.infer<typeof PlanReplannedPayload>;
  "plan.stale_detected": z.infer<typeof PlanStaleDetectedPayload>;
  "step.ready": z.infer<typeof StepReadyPayload>;
  "step.dispatched": z.infer<typeof StepDispatchedPayload>;
  "step.binding_resolved": z.infer<typeof StepBindingResolvedPayload>;
  "step.tool_invoked": z.infer<typeof StepToolInvokedPayload>;
  "step.observation": z.infer<typeof StepObservationPayload>;
  "step.checks_evaluated": z.infer<typeof StepChecksEvaluatedPayload>;
  "step.outcome": z.infer<typeof StepOutcomePayload>;
  "step.retry_planned": z.infer<typeof StepRetryPlannedPayload>;
  "step.awaiting_approval": z.infer<typeof StepAwaitingApprovalPayload>;
  "todo.updated": z.infer<typeof TodoUpdatedPayload>;
  "permission.requested": z.infer<typeof PermissionRequestedPayload>;
  "permission.responded": z.infer<typeof PermissionRespondedPayload>;
  "permission.auto": z.infer<typeof PermissionAutoPayload>;
  "permission.denied": z.infer<typeof PermissionDeniedPayload>;
  "tool.invoked": z.infer<typeof ToolInvokedPayload>;
  "tool.succeeded": z.infer<typeof ToolSucceededPayload>;
  "tool.failed": z.infer<typeof ToolFailedPayload>;
  "tool.denied": z.infer<typeof ToolDeniedPayload>;
  "model.call_started": z.infer<typeof ModelCallStartedPayload>;
  "model.call_completed": z.infer<typeof ModelCallCompletedPayload>;
  "model.call_failed": z.infer<typeof ModelCallFailedPayload>;
  "context.assembled": z.infer<typeof ContextAssembledPayload>;
  "context.compacted": z.infer<typeof ContextCompactedPayload>;
  "context.budget_warning": z.infer<typeof ContextBudgetWarningPayload>;
  "memory.recorded": z.infer<typeof MemoryRecordedPayload>;
  "memory.retrieved": z.infer<typeof MemoryRetrievedPayload>;
  "skill.matched": z.infer<typeof SkillMatchedPayload>;
  "skill.loaded": z.infer<typeof SkillLoadedPayload>;
  "skill.proposed": z.infer<typeof SkillProposedPayload>;
  "skill.approved": z.infer<typeof SkillApprovedPayload>;
  "skill.rejected": z.infer<typeof SkillRejectedPayload>;
  "verifier.inner": z.infer<typeof VerifierInnerPayload>;
  "verifier.outer.grade": z.infer<typeof VerifierOuterGradePayload>;
  "verifier.meta.found": z.infer<typeof VerifierMetaFoundPayload>;
  "economics.budget_exceeded": z.infer<typeof EconomicsBudgetExceededPayload>;
  "economics.degraded": z.infer<typeof EconomicsDegradedPayload>;
  "economics.cache_ratio": z.infer<typeof EconomicsCacheRatioPayload>;
  "injection.suspected": z.infer<typeof InjectionSuspectedPayload>;
  "redaction.applied": z.infer<typeof RedactionAppliedPayload>;
  "policy.evaluated": z.infer<typeof PolicyEvaluatedPayload>;
  "checkpoint.created": z.infer<typeof CheckpointCreatedPayload>;
  "checkpoint.restored": z.infer<typeof CheckpointRestoredPayload>;
  "note.appended": z.infer<typeof NoteAppendedPayload>;
  "error.raised": z.infer<typeof ErrorRaisedPayload>;
  "replay.started": z.infer<typeof ReplayStartedPayload>;
  "replay.completed": z.infer<typeof ReplayCompletedPayload>;
  "audit.anchor": z.infer<typeof AuditAnchorPayload>;
};

/** Typed event for consumers: envelope + narrowed payload. */
export interface RunEvent<T extends EventType = EventType> extends EventEnvelope {
  type: T;
  payload: EventPayloadMap[T];
}

/** Runtime lookup of the zod schema for an event type. */
export function eventSchema(type: string): ZodType<unknown> | undefined {
  // SAFETY: hasOwn guards membership; the cast is the documented boundary
  // between untrusted string names and the closed event catalog.
  if (!Object.hasOwn(EVENT_SPEC_INDEX, type)) return undefined;
  return EVENT_SPEC_INDEX[type as EventType].schema;
}

/** Metadata lookup for UI/log rendering; unknown types degrade gracefully. */
export function eventMeta(type: string): EventMeta {
  if (!Object.hasOwn(EVENT_SPEC_INDEX, type)) return { category: "error", severity: "error" };
  return EVENT_SPEC_INDEX[type as EventType].meta;
}

/** All known event type names (for docs and settings UI). */
export function allEventTypes(): EventType[] {
  return Object.keys(EVENT_SPEC) as EventType[];
}

/** Type guard narrowing an unknown envelope to a typed RunEvent. */
export function isEvent<T extends EventType>(ev: EventEnvelope, type: T): ev is RunEvent<T> {
  return ev.type === type;
}
