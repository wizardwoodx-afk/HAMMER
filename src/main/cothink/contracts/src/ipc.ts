/**
 * Renderer ⇄ preload ⇄ main typed contract (blueprint §3.2, §5.2).
 *
 * The preload bridge exposes ONLY the methods below — no raw ipcRenderer, no
 * arbitrary channel dispatch. Every request and response is schema-validated
 * on both sides; the main process additionally validates the sender frame.
 */

import { z } from "zod/v3";
import { RunRecordSchema, RunSummarySchema, RunBudgetSchema, type RunRecord, type RunSummary } from "./run.js";
import { PlanSnapshotSchema, PlanVersionRecordSchema, type PlanSnapshot, type PlanVersionRecord } from "./plan.js";
import { PlanContractSchema, ApprovalRecordSchema, ApprovalPolicySettingsSchema, type ApprovalRecord, type PlanContract, type ApprovalPolicySettings } from "./policy.js";
import { EventEnvelopeSchema, type EventEnvelopeJson } from "./events.js";
import {
  ArtifactRecordSchema,
  ArtifactVerificationSchema,
  ProvenanceRecordSchema,
  type ArtifactRecord,
  type ArtifactVerification,
  type ProvenanceRecord,
} from "./artifacts.js";
import { ModelConfigSchema, type ModelConfig } from "./provider.js";
import {
  CapsuleManifestSchema,
  type CapsuleManifest,
  type CapsuleExportPreview,
  type CapsuleExportResult,
  type CapsuleImportResult,
} from "./capsule.js";
import { WorkspaceGrantSchema, type WorkspaceGrant } from "./policy.js";
import { SkillDescriptorSchema } from "./skill-descriptor.js";
import {
  AttentionDecisionSchema,
  CommitmentSchema,
  ContextClaimSchema,
  ConnectorAccountSchema,
  GoalSchema,
  HandoffCapsuleSchema,
  HomeOverviewSchema,
  AttentionPolicySchema,
  ReceptivityProfileSchema,
  KnowledgeQuerySchema,
  OperationalReportSchema,
  TrendReportSchema,
  OpportunitySchema,
  PlaybookSchema,
  RoutineSchema,
  SurfaceIdSchema,
  WorkspaceProvenanceSchema,
  type AttentionDecision,
  type Commitment,
  type ContextClaim,
  type ConnectorAccount,
  type Goal,
  type HandoffCapsule,
  type HomeOverview,
  type KnowledgeQuery,
  type OperationalReport,
  type TrendReport,
  type Opportunity,
  type Playbook,
  type Routine,
  type SurfaceId,
  type WorkspaceProvenance,
} from "./workspace.js";

/* ------------------------------------------------------------------ *
 * Shared shapes
 * ------------------------------------------------------------------ */

export const ApiErrorShapeSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    retryable: z.boolean().default(false),
  })
  .strict();
export type ApiErrorShape = z.infer<typeof ApiErrorShapeSchema>;

export interface ApiFailure {
  readonly ok: false;
  readonly error: ApiErrorShape;
}

export type ApiOk<T> = { readonly ok: true } & T;
export type ApiResult<T> = ApiOk<T> | ApiFailure;

function resultSchema<T extends z.ZodRawShape>(value: z.ZodObject<T>) {
  return z.union([
    value.extend({ ok: z.literal(true) as z.ZodLiteral<true> }).passthrough(),
    z.object({ ok: z.literal(false), error: ApiErrorShapeSchema }),
  ]);
}

export const RecoveryCardKindSchema = z.enum([
  "uncertain-remote",
  "conflict-local",
  "stale-approval",
  "interrupted-tool",
]);
export type RecoveryCardKind = z.infer<typeof RecoveryCardKindSchema>;

export const RecoveryCardSchema = z
  .object({
    actionId: z.string().min(1),
    runId: z.string().min(1),
    runTitle: z.string().min(1),
    kind: RecoveryCardKindSchema,
    detail: z.string().min(1).max(4000),
    toolId: z.string().min(1),
    targetSummary: z.string().min(1).max(2000),
    options: z.array(z.enum(["retry", "abandon", "reconcile", "ask-user", "view-diff"])).min(1),
  })
  .strict();
export type RecoveryCard = z.infer<typeof RecoveryCardSchema>;

/* ------------------------------------------------------------------ *
 * Channel maps: request/response schema pairs per channel
 * ------------------------------------------------------------------ */

export const IPC_CHANNELS = [
  "app:info",
  "runs:list",
  "runs:get",
  "runs:create",
  "runs:start",
  "runs:pause",
  "runs:resume",
  "runs:cancel",
  "runs:answer",
  "runs:approvePlan",
  "runs:rejectPlan",
  "runs:revisePlan",
  "runs:approveAction",
  "runs:rejectAction",
  "runs:extendContract",
  "plans:versions",
  "approvals:pending",
  "approvals:history",
  "events:list",
  "artifacts:list",
  "artifact:get",
  "artifact:content",
  "grants:list",
  "grants:pickFolder",
  "grants:add",
  "grants:revoke",
  "provider:get",
  "provider:set",
  "provider:test",
  "skills:list",
  "skills:reload",
  "capsule:exportPreview",
  "capsule:exportRun",
  "capsule:importPreview",
  "capsule:importRun",
  "settings:get",
  "settings:set",
  "recovery:list",
  "recovery:resolve",
  "home:overview",
  "goals:list",
  "goals:create",
  "goals:update",
  "opportunities:list",
  "opportunities:decide",
  "knowledge:list",
  "knowledge:add",
  "knowledge:forget",
  "commitments:list",
  "commitments:create",
  "commitments:complete",
  "drift:acknowledge",
  "attention:policy",
  "attention:setPolicy",
  "attention:profile",
  "attention:forget",
  "report:trend",
  "playbooks:list",
  "playbooks:run",
  "routines:list",
  "routines:create",
  "routines:toggle",
  "connectors:list",
  "connectors:add",
  "connectors:sync",
  "report:daily",
  "handoff:create",
  "handoff:latest",
] as const;

export type IpcChannel = (typeof IPC_CHANNELS)[number];

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === "string" && (IPC_CHANNELS as readonly string[]).includes(value);
}

const RunIdInput = z.object({ runId: z.string().min(1) }).strict();

export const IpcRequestSchemas = {
  "app:info": z.object({}).strict(),
  "runs:list": z.object({ limit: z.number().int().min(1).max(500).default(100), activeOnly: z.boolean().default(false) }).strict(),
  "runs:get": RunIdInput,
  "runs:create": z.object({ goal: z.string().min(1).max(20_000), budget: RunBudgetSchema.nullable().default(null) }).strict(),
  "runs:start": RunIdInput,
  "runs:pause": RunIdInput,
  "runs:resume": RunIdInput,
  "runs:cancel": z.object({ runId: z.string().min(1), note: z.string().max(2000).nullable().default(null) }).strict(),
  "runs:answer": z.object({ runId: z.string().min(1), text: z.string().min(1).max(20_000) }).strict(),
  "runs:approvePlan": z.object({ runId: z.string().min(1), revision: z.number().int().nonnegative() }).strict(),
  "runs:rejectPlan": z.object({ runId: z.string().min(1), revision: z.number().int().nonnegative(), feedback: z.string().min(1).max(4000) }).strict(),
  "runs:revisePlan": z.object({ runId: z.string().min(1), instruction: z.string().min(1).max(4000) }).strict(),
  "runs:approveAction": z.object({ approvalId: z.string().min(1) }).strict(),
  "runs:rejectAction": z.object({ approvalId: z.string().min(1), feedback: z.string().max(4000).nullable().default(null) }).strict(),
  "runs:extendContract": z.object({ runId: z.string().min(1), contract: PlanContractSchema }).strict(),
  "plans:versions": z.object({ runId: z.string().min(1) }).strict(),
  "approvals:pending": z.object({ runId: z.string().min(1).nullable().default(null) }).strict(),
  "approvals:history": z.object({ runId: z.string().min(1).nullable().default(null), limit: z.number().int().min(1).max(500).default(100) }).strict(),
  "events:list": z
    .object({ runId: z.string().min(1), afterSeq: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(2000).default(500) })
    .strict(),
  "artifacts:list": RunIdInput,
  "artifact:get": z.object({ artifactId: z.string().min(1) }).strict(),
  "artifact:content": z.object({ artifactId: z.string().min(1), maxBytes: z.number().int().min(1).max(2_097_152).default(262_144) }).strict(),
  "grants:list": z.object({}).strict(),
  "grants:pickFolder": z.object({}).strict(),
  "grants:add": z.object({ path: z.string().min(1).max(4096), operations: z.array(z.enum(["read", "list", "search", "create", "edit", "delete", "move"])).min(1) }).strict(),
  "grants:revoke": z.object({ grantId: z.string().min(1) }).strict(),
  "provider:get": z.object({}).strict(),
  "provider:set": z.object({ config: ModelConfigSchema, apiKey: z.string().max(500).nullable().default(null) }).strict(),
  "provider:test": z.object({ config: ModelConfigSchema, apiKey: z.string().max(500).nullable().default(null) }).strict(),
  "skills:list": z.object({}).strict(),
  "skills:reload": z.object({}).strict(),
  "capsule:exportPreview": z.object({ runId: z.string().min(1), artifactIds: z.array(z.string().min(1)).max(500).default([]) }).strict(),
  "capsule:exportRun": z
    .object({ runId: z.string().min(1), artifactIds: z.array(z.string().min(1)).max(500).default([]), redactionLevel: z.enum(["minimal", "standard", "strict"]).default("standard") })
    .strict(),
  "capsule:importPreview": z.object({ path: z.string().min(1).max(4096) }).strict(),
  "capsule:importRun": z.object({ path: z.string().min(1).max(4096) }).strict(),
  "settings:get": z.object({}).strict(),
  "settings:set": z.object({ patch: z.record(z.unknown()) }).strict(),
  "recovery:list": z.object({}).strict(),
  "recovery:resolve": z.object({ actionId: z.string().min(1), choice: z.enum(["retry", "abandon", "reconcile", "ask-user"]) }).strict(),
  "home:overview": z.object({}).strict(),
  "goals:list": z.object({}).strict(),
  "goals:create": z
    .object({
      title: z.string().min(1).max(300),
      description: z.string().max(4000).default(""),
      priority: z.number().int().min(1).max(5).default(3),
      deadline: z.string().min(1).nullable().default(null),
      tags: z.array(z.string().min(1).max(80)).max(20).default([]),
    })
    .strict(),
  "goals:update": z
    .object({
      goalId: z.string().min(1),
      patch: z
        .object({
          title: z.string().min(1).max(300).optional(),
          description: z.string().max(4000).optional(),
          status: z.enum(["active", "paused", "achieved", "dropped"]).optional(),
          priority: z.number().int().min(1).max(5).optional(),
          progress: z.number().min(0).max(100).optional(),
          deadline: z.string().min(1).nullable().optional(),
          tags: z.array(z.string().min(1).max(80)).max(20).optional(),
        })
        .strict(),
    })
    .strict(),
  "opportunities:list": z.object({ status: z.enum(["new", "accepted", "dismissed", "snoozed", "expired"]).nullable().default(null) }).strict(),
  "opportunities:decide": z
    .object({
      opportunityId: z.string().min(1),
      decision: z.enum(["accepted", "dismissed", "snoozed"]),
      reason: z.string().max(2000).nullable().default(null),
    })
    .strict(),
  "knowledge:list": z.object({ includeQuarantined: z.boolean().default(false), limit: z.number().int().min(1).max(500).default(200) }).strict(),
  "knowledge:add": z
    .object({
      statement: z.string().min(1).max(4000),
      subject: z.string().min(1).max(200),
      trust: z.enum(["user-stated", "verified", "inferred", "untrusted"]),
      confidence: z.number().min(0).max(1),
      source: WorkspaceProvenanceSchema,
      tags: z.array(z.string().min(1).max(80)).max(30).default([]),
      expiresAt: z.string().min(1).nullable().default(null),
    })
    .strict(),
  "knowledge:forget": z.object({ claimId: z.string().min(1) }).strict(),
  "commitments:list": z.object({ status: z.enum(["open", "done", "missed", "cancelled"]).nullable().default(null) }).strict(),
  "commitments:create": z
    .object({
      title: z.string().min(1).max(300),
      detail: z.string().max(4000).default(""),
      dueAt: z.string().min(1),
      remindAt: z.string().min(1).nullable().default(null),
      goalId: z.string().min(1).nullable().default(null),
    })
    .strict(),
  "commitments:complete": z.object({ commitmentId: z.string().min(1), note: z.string().max(2000).nullable().default(null) }).strict(),
  "drift:acknowledge": z.object({ signalId: z.string().min(1) }).strict(),
  "attention:policy": z.object({}).strict(),
  "attention:setPolicy": z.object({ policy: AttentionPolicySchema }).strict(),
  "attention:profile": z.object({}).strict(),
  "attention:forget": z.object({}).strict(),
  "playbooks:list": z.object({}).strict(),
  "playbooks:run": z
    .object({
      playbookId: z.string().min(1),
      inputs: z.record(z.string().max(1000)).default({}),
      goalOverride: z.string().min(1).max(2000).nullable().default(null),
    })
    .strict(),
  "routines:list": z.object({}).strict(),
  "routines:create": z
    .object({
      playbookId: z.string().min(1),
      name: z.string().min(1).max(200),
      cron: z.string().min(1).max(120),
      goalTemplate: z.string().min(1).max(2000),
      timezone: z.string().min(1).max(80).default("UTC"),
    })
    .strict(),
  "routines:toggle": z.object({ routineId: z.string().min(1), enabled: z.boolean() }).strict(),
  "connectors:list": z.object({}).strict(),
  "connectors:add": z.object({ connectorId: z.string().min(1).max(100), displayName: z.string().min(1).max(200) }).strict(),
  "connectors:sync": z
    .object({
      accountId: z.string().min(1),
      payload: z.string().max(2_000_000),
      consentScope: z.string().min(1).max(4096),
    })
    .strict(),
  "report:daily": z.object({ days: z.number().int().min(1).max(90).default(7) }).strict(),
  "report:trend": z.object({ days: z.number().int().min(1).max(90).default(7) }).strict(),
  "handoff:create": z
    .object({
      title: z.string().min(1).max(300),
      summary: z.string().min(1).max(8000),
      surface: SurfaceIdSchema.default("conversation"),
      runId: z.string().min(1).nullable().default(null),
      goalId: z.string().min(1).nullable().default(null),
      openQuestions: z.array(z.string().min(1).max(1000)).max(50).default([]),
    })
    .strict(),
  "handoff:latest": z.object({}).strict(),
} satisfies Record<IpcChannel, z.ZodTypeAny>;

export type IpcRequestOf<C extends IpcChannel> = z.infer<(typeof IpcRequestSchemas)[C]>;

export const IpcResponseSchemas = {
  "app:info": resultSchema(
    z.object({
      appVersion: z.string().min(1),
      platform: z.string().min(1),
      policyVersion: z.number().int().nonnegative(),
      planSchemaVersion: z.number().int().nonnegative(),
      capsuleFormatVersion: z.number().int().nonnegative(),
      engineReady: z.boolean(),
      engineProblem: z.string().max(2000).nullable(),
    }),
  ),
  "runs:list": resultSchema(z.object({ runs: z.array(RunSummarySchema) })),
  "runs:get": resultSchema(
    z.object({
      run: RunRecordSchema.nullable(),
      planSnapshot: PlanSnapshotSchema.nullable(),
      contract: PlanContractSchema.nullable(),
    }),
  ),
  "runs:create": resultSchema(z.object({ runId: z.string().min(1) })),
  "runs:start": resultSchema(z.object({})),
  "runs:pause": resultSchema(z.object({})),
  "runs:resume": resultSchema(z.object({})),
  "runs:cancel": resultSchema(z.object({})),
  "runs:answer": resultSchema(z.object({})),
  "runs:approvePlan": resultSchema(z.object({})),
  "runs:rejectPlan": resultSchema(z.object({})),
  "runs:revisePlan": resultSchema(z.object({})),
  "runs:approveAction": resultSchema(z.object({})),
  "runs:rejectAction": resultSchema(z.object({})),
  "runs:extendContract": resultSchema(z.object({})),
  "plans:versions": resultSchema(z.object({ versions: z.array(PlanVersionRecordSchema) })),
  "approvals:pending": resultSchema(z.object({ approvals: z.array(ApprovalRecordSchema) })),
  "approvals:history": resultSchema(z.object({ approvals: z.array(ApprovalRecordSchema) })),
  "events:list": resultSchema(z.object({ events: z.array(EventEnvelopeSchema), nextSeq: z.number().int().nonnegative() })),
  "artifacts:list": resultSchema(z.object({ artifacts: z.array(ArtifactRecordSchema) })),
  "artifact:get": resultSchema(
    z.object({
      artifact: ArtifactRecordSchema.nullable(),
      provenance: ProvenanceRecordSchema.nullable(),
      verification: ArtifactVerificationSchema.nullable(),
    }),
  ),
  "artifact:content": resultSchema(
    z.object({ text: z.string().max(2_097_152), hash: z.string().min(1), truncated: z.boolean() }),
  ),
  "grants:list": resultSchema(z.object({ grants: z.array(WorkspaceGrantSchema) })),
  "grants:pickFolder": resultSchema(z.object({ path: z.string().min(1).nullable() })),
  "grants:add": resultSchema(z.object({ grant: WorkspaceGrantSchema })),
  "grants:revoke": resultSchema(z.object({})),
  "provider:get": resultSchema(
    z.object({ config: ModelConfigSchema.nullable(), hasApiKey: z.boolean() }),
  ),
  "provider:set": resultSchema(z.object({})),
  "provider:test": resultSchema(z.object({ ok: z.boolean(), latencyMs: z.number().int().nonnegative().nullable(), message: z.string().max(1000).nullable() })),
  "skills:list": resultSchema(z.object({ skills: z.array(SkillDescriptorSchema) })),
  "skills:reload": resultSchema(z.object({ count: z.number().int().nonnegative() })),
  "capsule:exportPreview": resultSchema(
    z.object({
      artifactCount: z.number().int().nonnegative(),
      eventCount: z.number().int().nonnegative(),
      estimatedBytes: z.number().int().nonnegative(),
      excluded: z.array(z.object({ kind: z.string(), reason: z.string() }).strict()),
    }),
  ),
  "capsule:exportRun": resultSchema(
    z.object({
      capsuleId: z.string().min(1),
      outputPath: z.string().min(1),
      entryCount: z.number().int().nonnegative(),
      totalBytes: z.number().int().nonnegative(),
    }),
  ),
  "capsule:importPreview": resultSchema(
    z.object({
      manifest: CapsuleManifestSchema.nullable(),
      problem: z.string().max(2000).nullable(),
    }),
  ),
  "capsule:importRun": resultSchema(
    z.object({
      importedRunId: z.string().min(1),
      artifactCount: z.number().int().nonnegative(),
      eventCount: z.number().int().nonnegative(),
      warnings: z.array(z.string().min(1)),
    }),
  ),
  "settings:get": resultSchema(z.object({ settings: ApprovalPolicySettingsSchema.passthrough() })),
  "settings:set": resultSchema(z.object({ settings: ApprovalPolicySettingsSchema.passthrough() })),
  "recovery:list": resultSchema(z.object({ cards: z.array(RecoveryCardSchema) })),
  "recovery:resolve": resultSchema(z.object({})),
  "home:overview": resultSchema(z.object({ overview: HomeOverviewSchema })),
  "goals:list": resultSchema(z.object({ goals: z.array(GoalSchema) })),
  "goals:create": resultSchema(z.object({ goal: GoalSchema })),
  "goals:update": resultSchema(z.object({ goal: GoalSchema })),
  "opportunities:list": resultSchema(z.object({ opportunities: z.array(OpportunitySchema) })),
  "opportunities:decide": resultSchema(z.object({ opportunity: OpportunitySchema.nullable() })),
  "knowledge:list": resultSchema(z.object({ claims: z.array(ContextClaimSchema) })),
  "knowledge:add": resultSchema(
    z.object({
      claim: ContextClaimSchema,
      activated: z.boolean(),
      reason: z.string().max(1000),
      superseded: z.array(z.string().min(1)).default([]),
    }),
  ),
  "knowledge:forget": resultSchema(z.object({ forgotten: z.boolean() })),
  "commitments:list": resultSchema(z.object({ commitments: z.array(CommitmentSchema) })),
  "commitments:create": resultSchema(z.object({ commitment: CommitmentSchema })),
  "commitments:complete": resultSchema(z.object({ commitment: CommitmentSchema.nullable() })),
  "drift:acknowledge": resultSchema(z.object({ acknowledged: z.boolean() })),
  "attention:policy": resultSchema(z.object({ policy: AttentionPolicySchema })),
  "attention:setPolicy": resultSchema(z.object({ policy: AttentionPolicySchema })),
  "attention:profile": resultSchema(z.object({ profile: ReceptivityProfileSchema })),
  "attention:forget": resultSchema(z.object({ forgotten: z.boolean() })),
  "playbooks:list": resultSchema(z.object({ playbooks: z.array(PlaybookSchema) })),
  "playbooks:run": resultSchema(z.object({ runId: z.string().min(1), playbookId: z.string().min(1) })),
  "routines:list": resultSchema(z.object({ routines: z.array(RoutineSchema) })),
  "routines:create": resultSchema(z.object({ routine: RoutineSchema })),
  "routines:toggle": resultSchema(z.object({ toggled: z.boolean() })),
  "connectors:list": resultSchema(
    z.object({
      connectors: z.array(
        z.object({
          connectorId: z.string().min(1),
          name: z.string().min(1),
          kind: z.string().min(1),
          description: z.string().min(1),
          scopes: z.array(z.string().min(1)),
          account: ConnectorAccountSchema.nullable(),
        }),
      ),
    }),
  ),
  "connectors:add": resultSchema(z.object({ account: ConnectorAccountSchema })),
  "connectors:sync": resultSchema(
    z.object({
      account: ConnectorAccountSchema,
      signalCount: z.number().int().nonnegative(),
      opportunities: z.array(OpportunitySchema),
    }),
  ),
  "report:daily": resultSchema(z.object({ report: OperationalReportSchema })),
  "report:trend": resultSchema(z.object({ trend: TrendReportSchema })),
  "handoff:create": resultSchema(z.object({ capsule: HandoffCapsuleSchema })),
  "handoff:latest": resultSchema(z.object({ capsule: HandoffCapsuleSchema.nullable() })),
} satisfies Record<IpcChannel, z.ZodTypeAny>;

export type IpcResponseOf<C extends IpcChannel> = z.infer<(typeof IpcResponseSchemas)[C]>;

/* ------------------------------------------------------------------ *
 * Pushed events (main → renderer), delivered through onRunEvent only
 * ------------------------------------------------------------------ */

export const PushedEventSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("run-event"),
      runId: z.string().min(1),
      event: EventEnvelopeSchema,
    })
    .strict(),
  z.object({ kind: z.literal("runs-changed") }).strict(),
  z.object({ kind: z.literal("approvals-changed"), runId: z.string().min(1).nullable() }).strict(),
  z.object({ kind: z.literal("grants-changed") }).strict(),
  z.object({ kind: z.literal("recovery-changed") }).strict(),
  z.object({ kind: z.literal("workspace-changed"), scope: z.string().min(1).max(80) }).strict(),
  z.object({ kind: z.literal("provider-status"), message: z.string().min(1).max(500) }).strict(),
]);
export type PushedEvent = z.infer<typeof PushedEventSchema>;

export const RUN_EVENT_CHANNEL = "cowork:event";
export const ALLOWED_PUSH_CHANNELS: readonly string[] = [RUN_EVENT_CHANNEL];
/** Sync handshake channel used once at preload startup to pin the API version. */
export const APP_INFO_CHANNEL = "cowork:app-info";

/* ------------------------------------------------------------------ *
 * The exact surface the preload bridge exposes to the renderer
 * ------------------------------------------------------------------ */

export type IpcInvoke = <C extends IpcChannel>(channel: C, payload: IpcRequestOf<C>) => Promise<IpcResponseOf<C>>;

export interface PreloadApi {
  readonly invoke: IpcInvoke;
  readonly onPushedEvent: (handler: (event: PushedEvent) => void) => () => void;
  readonly apiVersion: 1;
}

export const PRELOAD_API_VERSION = 1;

export type {
  RunRecord,
  RunSummary,
  PlanSnapshot,
  PlanContract,
  ApprovalRecord,
  EventEnvelopeJson,
  ArtifactRecord,
  ArtifactVerification,
  ProvenanceRecord,
  ModelConfig,
  CapsuleManifest,
  CapsuleExportPreview,
  CapsuleExportResult,
  CapsuleImportResult,
  WorkspaceGrant,
  ApprovalPolicySettings,
};

export { RunRecordSchema, RunSummarySchema, PlanSnapshotSchema, PlanContractSchema, ApprovalRecordSchema, PlanVersionRecordSchema };
