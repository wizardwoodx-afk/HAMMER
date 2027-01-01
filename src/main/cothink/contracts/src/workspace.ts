/**
 * Workspace-domain contracts: goals, proactive opportunities, attention
 * decisions, knowledge claims, commitments, playbooks, routines, briefings,
 * connector accounts, operational reports, and handoff capsules.
 *
 * These are the durable nouns of the product. Every one of them is a schema
 * first, so storage, IPC, and the renderer cannot disagree about its shape.
 */

import { z } from "zod/v3";

/* ------------------------------------------------------------------ *
 * Shared
 * ------------------------------------------------------------------ */

export const WorkspaceProvenanceSchema = z
  .object({
    kind: z.enum(["file", "event", "connector", "claim", "user", "run", "artifact"]),
    id: z.string().min(1).max(500),
    label: z.string().min(1).max(300),
    uri: z.string().max(2000).nullable().default(null),
    observedAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type WorkspaceProvenance = z.infer<typeof WorkspaceProvenanceSchema>;

export const WorkspaceToneSchema = z.enum(["neutral", "work", "signal", "verify", "danger", "done"]);
export type WorkspaceTone = z.infer<typeof WorkspaceToneSchema>;

/* ------------------------------------------------------------------ *
 * Goals
 * ------------------------------------------------------------------ */

export const GoalStatusSchema = z.enum(["active", "paused", "achieved", "dropped"]);
export type GoalStatus = z.infer<typeof GoalStatusSchema>;

export const GoalSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(300),
    description: z.string().max(4000).default(""),
    status: GoalStatusSchema.default("active"),
    priority: z.number().int().min(1).max(5).default(3),
    progress: z.number().min(0).max(100).default(0),
    deadline: z.string().min(1).nullable().default(null),
    tags: z.array(z.string().min(1).max(80)).max(20).default([]),
    source: z.enum(["user", "radar", "import"]).default("user"),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    lastTouchedAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type Goal = z.infer<typeof GoalSchema>;

/* ------------------------------------------------------------------ *
 * Opportunities and attention
 * ------------------------------------------------------------------ */

export const OpportunityStatusSchema = z.enum(["new", "accepted", "dismissed", "snoozed", "expired"]);
export type OpportunityStatus = z.infer<typeof OpportunityStatusSchema>;

export const OpportunitySchema = z
  .object({
    id: z.string().min(1),
    goalId: z.string().min(1).nullable().default(null),
    title: z.string().min(1).max(300),
    summary: z.string().min(1).max(4000),
    nextStep: z.string().min(1).max(2000),
    expectedBenefit: z.string().min(1).max(1000),
    missingInformation: z.array(z.string().min(1).max(500)).max(20).default([]),
    sourceRefs: z.array(WorkspaceProvenanceSchema).min(1).max(50),
    sourceEventIds: z.array(z.string().min(1)).max(100).default([]),
    score: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
    status: OpportunityStatusSchema.default("new"),
    expiresAt: z.string().min(1),
    createdAt: z.string().min(1),
    decidedAt: z.string().min(1).nullable().default(null),
    decisionReason: z.string().max(2000).nullable().default(null),
    snoozedUntil: z.string().min(1).nullable().default(null),
  })
  .strict();
export type Opportunity = z.infer<typeof OpportunitySchema>;

export const AttentionDecisionSchema = z
  .object({
    id: z.string().min(1),
    opportunityId: z.string().min(1),
    decision: z.enum(["surface", "hold", "suppress"]),
    reason: z.string().min(1).max(1000),
    score: z.number().min(0).max(1),
    budgetRemaining: z.number().int().nonnegative(),
    decidedAt: z.string().min(1),
  })
  .strict();
export type AttentionDecision = z.infer<typeof AttentionDecisionSchema>;

export const QuietHoursSchema = z
  .object({
    enabled: z.boolean().default(true),
    startMinute: z.number().int().min(0).max(1439).default(21 * 60),
    endMinute: z.number().int().min(0).max(1439).default(8 * 60),
    timezone: z.string().min(1).max(80).default("local"),
  })
  .strict();
export type QuietHours = z.infer<typeof QuietHoursSchema>;

export const AttentionPolicySchema = z
  .object({
    /** Maximum surfaced opportunities per rolling window. */
    windowMinutes: z.number().int().min(1).max(1440).default(180),
    maxSurfaced: z.number().int().min(0).max(100).default(3),
    minScore: z.number().min(0).max(1).default(0.55),
    duplicateWindowMinutes: z.number().int().min(1).max(10_080).default(1440),
    quietHours: QuietHoursSchema.default({}),
    /** Dismissals at or above this count suppress the same goal for a while. */
    dismissalThreshold: z.number().int().min(1).max(20).default(3),
    dismissalCooldownMinutes: z.number().int().min(1).max(43_200).default(720),
    /** Maximum events admitted through Stage A per rolling hour (blueprint §11.2). */
    rateBudgetPerHour: z.number().int().min(1).max(1000).default(60),
  })
  .strict();
export type AttentionPolicy = z.infer<typeof AttentionPolicySchema>;

/* ------------------------------------------------------------------ *
 * Signal events (blueprint §11.1)
 * ------------------------------------------------------------------ */

/** Where an event may come from; continuous visual capture is not a source. */
export const EventKindSchema = z.enum([
  "explicit-command",
  "schedule",
  "calendar-change",
  "file-change",
  "task-status",
  "app-resume",
  "focus-state",
  "commitment-due",
  "deadline-approaching",
  "goal-stale",
]);
export type EventKind = z.infer<typeof EventKindSchema>;

/**
 * The typed event envelope every permitted source normalizes into. Provenance
 * and consent-scope references are mandatory: an event without them cannot
 * enter Stage A. `payloadRef` addresses the payload; the payload itself never
 * rides in the envelope.
 */
export const SignalEventSchema = z
  .object({
    id: z.string().min(1),
    sourceId: z.string().min(1).max(500),
    sourceEventId: z.string().min(1).max(500),
    kind: EventKindSchema,
    observedAt: z.string().min(1),
    occurredAt: z.string().min(1).nullable().default(null),
    sourceRevision: z.string().max(200).nullable().default(null),
    consentScopeId: z.string().min(1).max(200),
    sensitivity: z.enum(["normal", "personal", "sensitive"]).default("normal"),
    payloadRef: z.string().min(1).max(1000),
    expiresAt: z.string().min(1).nullable().default(null),
    deduplicationKey: z.string().min(1).max(500),
  })
  .strict();
export type SignalEvent = z.infer<typeof SignalEventSchema>;

/** How well-supported a candidate opportunity is (blueprint §11.3). */
export const EvidenceCategorySchema = z.enum(["direct-confirmed", "source-supported", "speculative"]);
export type EvidenceCategory = z.infer<typeof EvidenceCategorySchema>;

/** The documented-scale breakdown of the §11.3 utility score. */
export const UtilityBreakdownSchema = z
  .object({
    benefit: z.number().min(0).max(1),
    evidenceConfidence: z.number().min(0).max(1),
    deadlineUrgency: z.number().min(0).max(1),
    goalPriority: z.number().min(0).max(1),
    interruptionCost: z.number().min(0).max(1),
    privacyExposure: z.number().min(0).max(1),
    executionCost: z.number().min(0).max(1),
    repetitionPenalty: z.number().min(0).max(1),
    utility: z.number().min(-2).max(3),
    evidenceCategory: EvidenceCategorySchema,
  })
  .strict();
export type UtilityBreakdown = z.infer<typeof UtilityBreakdownSchema>;

/** Why a user dismissed a suggestion (blueprint §11.6); the system learns from this. */
export const DismissalReasonSchema = z.enum(["not-useful", "wrong-time", "wrong-topic", "too-frequent", "other"]);
export type DismissalReason = z.infer<typeof DismissalReasonSchema>;

/** Channel a notification may travel; push is opt-in per category, never global. */
export const NotificationChannelSchema = z.enum(["inbox", "briefing", "notify"]);
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>;

/**
 * A persisted notification decision (blueprint §11.4): what was decided, under
 * which policy version, why, and what must be re-checked at delivery time.
 */
export const NotificationDecisionSchema = z
  .object({
    id: z.string().min(1),
    opportunityId: z.string().min(1),
    policyVersion: z.string().min(1).max(64),
    channel: NotificationChannelSchema,
    decision: z.enum(["surface", "hold", "suppress", "defer", "batch"]),
    reasonCodes: z.array(z.string().min(1).max(80)).max(20).default([]),
    /** Source revisions the decision was based on; delivery rechecks these. */
    sourceRevisions: z.array(z.string().min(1).max(300)).max(50).default([]),
    expiresAt: z.string().min(1).nullable().default(null),
    budgetConsumed: z.number().int().min(0).default(0),
    decidedAt: z.string().min(1),
    deliveredAt: z.string().min(1).nullable().default(null),
    /** Null until delivery; false means the proposal was dropped as stale. */
    freshAtDelivery: z.boolean().nullable().default(null),
  })
  .strict();
export type NotificationDecision = z.infer<typeof NotificationDecisionSchema>;

/* ------------------------------------------------------------------ *
 * Knowledge claims
 * ------------------------------------------------------------------ */

export const ClaimTrustSchema = z.enum(["user-stated", "verified", "inferred", "untrusted"]);
export type ClaimTrust = z.infer<typeof ClaimTrustSchema>;

export const ClaimStatusSchema = z.enum(["active", "quarantined", "expired", "forgotten"]);
export type ClaimStatus = z.infer<typeof ClaimStatusSchema>;

/** How carefully a claim may be surfaced. Retrieval in a narrower egress mode excludes above its ceiling. */
export const ClaimSensitivitySchema = z.enum(["normal", "personal", "sensitive"]);
export type ClaimSensitivity = z.infer<typeof ClaimSensitivitySchema>;

export const ContextClaimSchema = z
  .object({
    id: z.string().min(1),
    statement: z.string().min(1).max(4000),
    subject: z.string().min(1).max(200),
    source: WorkspaceProvenanceSchema,
    confidence: z.number().min(0).max(1),
    trust: ClaimTrustSchema,
    status: ClaimStatusSchema.default("active"),
    sensitivity: ClaimSensitivitySchema.default("normal"),
    pinned: z.boolean().default(false),
    /** Set only for session-scope claims; a session claim never persists past its session. */
    sessionId: z.string().min(1).nullable().default(null),
    tags: z.array(z.string().min(1).max(80)).max(30).default([]),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    expiresAt: z.string().min(1).nullable().default(null),
    lastUsedAt: z.string().min(1).nullable().default(null),
    supersedesId: z.string().min(1).nullable().default(null),
  })
  .strict();
export type ContextClaim = z.infer<typeof ContextClaimSchema>;

/**
 * A registered knowledge source. Claims cite provenance, but revocation needs
 * a stable registry entry: deleting a file or revoking a connector must sweep
 * every claim that came from it, including claims derived from those claims.
 */
export const KnowledgeSourceSchema = z
  .object({
    id: z.string().min(1).max(500),
    kind: z.enum(["file", "folder", "document", "calendar", "connector", "web", "manual"]),
    label: z.string().min(1).max(300),
    rootPath: z.string().max(1000).nullable().default(null),
    consentScope: z.string().min(1).max(200),
    revision: z.string().max(200).nullable().default(null),
    registeredAt: z.string().min(1),
    revokedAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type KnowledgeSource = z.infer<typeof KnowledgeSourceSchema>;

/** One claim derived from another; revocation walks this graph transitively. */
export const ClaimDerivationSchema = z
  .object({
    id: z.string().min(1),
    claimId: z.string().min(1),
    derivedFromId: z.string().min(1),
    createdAt: z.string().min(1),
  })
  .strict();
export type ClaimDerivation = z.infer<typeof ClaimDerivationSchema>;

/** A user decision on a quarantined claim. Only a user review can activate it. */
export const ClaimReviewSchema = z
  .object({
    id: z.string().min(1),
    claimId: z.string().min(1),
    decision: z.enum(["accept", "reject"]),
    note: z.string().max(2000).default(""),
    decidedAt: z.string().min(1),
  })
  .strict();
export type ClaimReview = z.infer<typeof ClaimReviewSchema>;

/** Retention defaults. Learning is off until the user turns it on. */
export const KnowledgeRetentionPolicySchema = z
  .object({
    learningEnabled: z.boolean().default(false),
    sessionOnly: z.boolean().default(false),
    inferredTtlDays: z.number().int().min(1).max(3650).default(90),
    untrustedReviewDays: z.number().int().min(1).max(365).default(14),
    maxClaims: z.number().int().min(10).max(100_000).default(5000),
  })
  .strict();
export type KnowledgeRetentionPolicy = z.infer<typeof KnowledgeRetentionPolicySchema>;

/** A user-triggered export: the whole vault or one subject, with provenance. */
export const KnowledgeExportSchema = z
  .object({
    exportedAt: z.string().min(1),
    claims: z.array(ContextClaimSchema),
    sources: z.array(KnowledgeSourceSchema),
  })
  .strict();
export type KnowledgeExport = z.infer<typeof KnowledgeExportSchema>;

export const KnowledgeQuerySchema = z
  .object({
    text: z.string().max(500).default(""),
    subject: z.string().max(200).nullable().default(null),
    tags: z.array(z.string().min(1).max(80)).max(10).default([]),
    minConfidence: z.number().min(0).max(1).default(0),
    includeQuarantined: z.boolean().default(false),
    /** Claims above this sensitivity are excluded from the result entirely. */
    sensitivityMax: ClaimSensitivitySchema.nullable().default(null),
    pinnedOnly: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export type KnowledgeQuery = z.infer<typeof KnowledgeQuerySchema>;

/* ------------------------------------------------------------------ *
 * Commitments
 * ------------------------------------------------------------------ */

export const CommitmentStatusSchema = z.enum(["open", "done", "missed", "cancelled"]);
export type CommitmentStatus = z.infer<typeof CommitmentStatusSchema>;

export const CommitmentSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(300),
    detail: z.string().max(4000).default(""),
    status: CommitmentStatusSchema.default("open"),
    /** The explicit user statement or approved extraction behind the commitment. */
    statement: z.string().max(4000).default(""),
    /** False while the wording was too vague to count without user confirmation. */
    confirmed: z.boolean().default(true),
    /** Bumped on every user-accepted change; revisions record what moved. */
    revision: z.number().int().min(1).default(1),
    dueAt: z.string().min(1),
    remindAt: z.string().min(1).nullable().default(null),
    source: z.enum(["user", "run", "opportunity", "goal"]).default("user"),
    goalId: z.string().min(1).nullable().default(null),
    runId: z.string().min(1).nullable().default(null),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    completedAt: z.string().min(1).nullable().default(null),
    outcomeNote: z.string().max(2000).nullable().default(null),
  })
  .strict();
export type Commitment = z.infer<typeof CommitmentSchema>;

/** Evidence backing a commitment: the user's words, an artifact, or a scope-checked observation. */
export const CommitmentEvidenceSchema = z
  .object({
    id: z.string().min(1),
    commitmentId: z.string().min(1),
    kind: z.enum(["user-statement", "approved-extraction", "artifact", "observation", "scope-check"]),
    ref: z.string().min(1).max(1000),
    label: z.string().min(1).max(300),
    /** For absence evidence: the exact searched scope, never a global claim. */
    scope: z.string().max(1000).nullable().default(null),
    observedAt: z.string().min(1),
  })
  .strict();
export type CommitmentEvidence = z.infer<typeof CommitmentEvidenceSchema>;

/** A watched dependency: a prerequisite, a promised artifact, or a needed input. */
export const CommitmentDependencySchema = z
  .object({
    id: z.string().min(1),
    commitmentId: z.string().min(1),
    kind: z.enum(["prerequisite", "artifact", "input"]),
    description: z.string().min(1).max(1000),
    status: z.enum(["pending", "resolved", "missing"]).default("pending"),
    /** Where the artifact is expected, or where a missing-check searched. */
    scope: z.string().max(1000).nullable().default(null),
    resolvedAt: z.string().min(1).nullable().default(null),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type CommitmentDependency = z.infer<typeof CommitmentDependencySchema>;

/** One accepted change to a commitment. Silent changes never happen; this is the record. */
export const CommitmentRevisionSchema = z
  .object({
    id: z.string().min(1),
    commitmentId: z.string().min(1),
    field: z.enum(["title", "detail", "dueAt"]),
    from: z.string().max(4000),
    to: z.string().max(4000),
    reason: z.string().max(2000).default(""),
    by: z.enum(["user", "accepted-proposal"]).default("user"),
    at: z.string().min(1),
  })
  .strict();
export type CommitmentRevision = z.infer<typeof CommitmentRevisionSchema>;

/** A drift signal: evidence-backed divergence, with a suggested next step. Never auto-applied. */
export const DriftSignalSchema = z
  .object({
    id: z.string().min(1),
    commitmentId: z.string().min(1),
    kind: z.enum(["deadline-moved", "prerequisite-open", "artifact-missing", "overdue", "unconfirmed"]),
    severity: z.enum(["info", "warn", "high"]).default("info"),
    detail: z.string().min(1).max(2000),
    suggestedNextStep: z.string().max(2000).default(""),
    evidenceRefs: z.array(z.string().min(1).max(1000)).max(50).default([]),
    detectedAt: z.string().min(1),
    acknowledgedAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type DriftSignal = z.infer<typeof DriftSignalSchema>;

/* ------------------------------------------------------------------ *
 * Playbooks and routines
 * ------------------------------------------------------------------ */

export const PlaybookStepSchema = z
  .object({
    id: z.string().min(1).max(100),
    title: z.string().min(1).max(200),
    objective: z.string().min(1).max(2000),
    allowedTools: z.array(z.string().min(1).max(100)).min(1).max(20),
    expectedOutputs: z.array(z.string().min(1).max(500)).max(20).default([]),
    verification: z.array(z.string().min(1).max(500)).max(20).default([]),
    risk: z.enum(["read", "reversible-write", "external-write", "destructive"]).default("read"),
    optional: z.boolean().default(false),
  })
  .strict();
export type PlaybookStep = z.infer<typeof PlaybookStepSchema>;

export const PlaybookInputSchema = z
  .object({
    key: z.string().min(1).max(80),
    label: z.string().min(1).max(200),
    required: z.boolean().default(true),
    description: z.string().max(1000).default(""),
    example: z.string().max(500).nullable().default(null),
  })
  .strict();
export type PlaybookInput = z.infer<typeof PlaybookInputSchema>;

export const PlaybookSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(200),
    description: z.string().min(1).max(2000),
    version: z.number().int().min(1).default(1),
    category: z.enum(["research", "writing", "operations", "review", "personal", "custom"]).default("custom"),
    inputs: z.array(PlaybookInputSchema).max(20).default([]),
    steps: z.array(PlaybookStepSchema).min(1).max(20),
    completionCriteria: z.array(z.string().min(1).max(500)).max(20).default([]),
    builtIn: z.boolean().default(false),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type Playbook = z.infer<typeof PlaybookSchema>;

export const RoutineSchema = z
  .object({
    id: z.string().min(1),
    playbookId: z.string().min(1),
    name: z.string().min(1).max(200),
    cron: z.string().min(1).max(120),
    timezone: z.string().min(1).max(80).default("UTC"),
    enabled: z.boolean().default(true),
    goalTemplate: z.string().min(1).max(2000),
    lastRunAt: z.string().min(1).nullable().default(null),
    nextRunAt: z.string().min(1).nullable().default(null),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type Routine = z.infer<typeof RoutineSchema>;

/* ------------------------------------------------------------------ *
 * Playbook version lifecycle (blueprint U5)
 * ------------------------------------------------------------------ */

/** A permission a playbook version asks for, reviewed by the user. */
export const PlaybookPermissionRequestSchema = z
  .object({
    tool: z.string().min(1).max(100),
    scope: z.string().min(1).max(200),
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type PlaybookPermissionRequest = z.infer<typeof PlaybookPermissionRequestSchema>;

/** The frozen definition of one playbook version. */
export const PlaybookVersionDefinitionSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().min(1).max(2000),
    category: z.enum(["research", "writing", "operations", "review", "personal", "custom"]).default("custom"),
    inputs: z.array(PlaybookInputSchema).max(20).default([]),
    steps: z.array(PlaybookStepSchema).min(1).max(20),
    completionCriteria: z.array(z.string().min(1).max(500)).max(20).default([]),
    /** Conditions that must hold before the playbook may run at all. */
    preconditions: z.array(z.string().min(1).max(500)).max(20).default([]),
    permissionRequests: z.array(PlaybookPermissionRequestSchema).max(20).default([]),
  })
  .strict();
export type PlaybookVersionDefinition = z.infer<typeof PlaybookVersionDefinitionSchema>;

/** A regression fixture: given this input, the run must produce this outcome. */
export const PlaybookFixtureSchema = z
  .object({
    name: z.string().min(1).max(200),
    given: z.string().min(1).max(2000),
    expect: z.string().min(1).max(2000),
  })
  .strict();
export type PlaybookFixture = z.infer<typeof PlaybookFixtureSchema>;

export const PlaybookVersionStatusSchema = z.enum(["draft", "proposed", "active", "retired"]);
export type PlaybookVersionStatus = z.infer<typeof PlaybookVersionStatusSchema>;

export const PlaybookVersionSchema = z
  .object({
    id: z.string().min(1),
    playbookId: z.string().min(1),
    version: z.number().int().min(1),
    status: PlaybookVersionStatusSchema.default("draft"),
    definition: PlaybookVersionDefinitionSchema,
    /** Deterministic hash over the definition; review is bound to this identity. */
    manifestHash: z.string().min(1).max(64),
    /** Regression fixtures required before a version may be promoted. */
    fixtures: z.array(PlaybookFixtureSchema).max(50).default([]),
    reviewedBy: z.string().max(200).nullable().default(null),
    reviewedAt: z.string().min(1).nullable().default(null),
    /** True when this version introduces tools its predecessor never used. */
    requiresFreshAuthorization: z.boolean().default(false),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type PlaybookVersion = z.infer<typeof PlaybookVersionSchema>;

/** A user review decision on one version. The playbook cannot certify itself. */
export const PlaybookReviewSchema = z
  .object({
    id: z.string().min(1),
    playbookId: z.string().min(1),
    versionId: z.string().min(1),
    version: z.number().int().min(1),
    manifestHash: z.string().min(1).max(64),
    decision: z.enum(["approve", "reject"]),
    reviewer: z.string().min(1).max(200).default("user"),
    note: z.string().max(2000).default(""),
    at: z.string().min(1),
  })
  .strict();
export type PlaybookReview = z.infer<typeof PlaybookReviewSchema>;

/** A candidate improvement from a failed run. Accepting one only proposes a version. */
export const PlaybookImprovementSchema = z
  .object({
    id: z.string().min(1),
    playbookId: z.string().min(1),
    basedOnVersionId: z.string().min(1),
    runId: z.string().min(1).nullable().default(null),
    failureSummary: z.string().min(1).max(4000),
    proposedChange: z.string().min(1).max(4000),
    status: z.enum(["open", "accepted", "rejected"]).default("open"),
    createdAt: z.string().min(1),
    decidedAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type PlaybookImprovement = z.infer<typeof PlaybookImprovementSchema>;

/* ------------------------------------------------------------------ *
 * Connectors
 * ------------------------------------------------------------------ */

export const ConnectorStatusSchema = z.enum(["connected", "disconnected", "needs-auth", "error"]);
export type ConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

export const ConnectorAccountSchema = z
  .object({
    id: z.string().min(1),
    connectorId: z.string().min(1).max(100),
    displayName: z.string().min(1).max(200),
    status: ConnectorStatusSchema.default("disconnected"),
    scopes: z.array(z.string().min(1).max(200)).max(50).default([]),
    kind: z.enum(["calendar", "files", "tasks", "mail", "notes", "custom"]).default("custom"),
    lastSyncAt: z.string().min(1).nullable().default(null),
    lastError: z.string().max(1000).nullable().default(null),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    metadata: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  })
  .strict();
export type ConnectorAccount = z.infer<typeof ConnectorAccountSchema>;

/**
 * Per-connection synchronization state (blueprint §10.5): cursor, provider
 * revision, last success, and backoff. A provider event is a hint to refresh
 * scoped authoritative state — never trusted prose to execute.
 */
export const ConnectorSyncStateSchema = z
  .object({
    accountId: z.string().min(1),
    /** Opaque resume position; its meaning belongs to the adapter. */
    cursor: z.string().max(2000).nullable().default(null),
    providerRevision: z.string().max(200).nullable().default(null),
    lastSuccessAt: z.string().min(1).nullable().default(null),
    failureCount: z.number().int().min(0).default(0),
    /** No sync may start before this instant. */
    backoffUntil: z.string().min(1).nullable().default(null),
    updatedAt: z.string().min(1),
  })
  .strict();
export type ConnectorSyncState = z.infer<typeof ConnectorSyncStateSchema>;

/** A provider event reduced to a refresh hint. No prose survives in here. */
export const ConnectorEventHintSchema = z
  .object({
    id: z.string().min(1),
    accountId: z.string().min(1),
    kind: z.enum(["resource-changed", "resource-added", "resource-removed", "revision-bump"]),
    /** Which scoped resource to refresh; an id or path, never an instruction. */
    ref: z.string().max(1000).nullable().default(null),
    at: z.string().min(1),
    /** Digest of the raw event, for deduplication of repeated wake events. */
    digest: z.string().min(1).max(200),
  })
  .strict();
export type ConnectorEventHint = z.infer<typeof ConnectorEventHintSchema>;

/** What happens to indexed content when an account is disconnected. */
export const DisconnectChoiceSchema = z.enum(["purge", "retain-per-consent"]);
export type DisconnectChoice = z.infer<typeof DisconnectChoiceSchema>;

/* ------------------------------------------------------------------ *
 * Briefings and operational reporting
 * ------------------------------------------------------------------ */

export const BriefingItemSchema = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1).max(2000),
    detail: z.string().max(4000).default(""),
    refKind: z.enum(["goal", "opportunity", "commitment", "run", "artifact", "claim", "none"]).default("none"),
    refId: z.string().min(1).nullable().default(null),
    tone: WorkspaceToneSchema.default("neutral"),
    dueAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type BriefingItem = z.infer<typeof BriefingItemSchema>;

export const BriefingSectionSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(200),
    summary: z.string().max(2000).default(""),
    items: z.array(BriefingItemSchema).max(50).default([]),
  })
  .strict();
export type BriefingSection = z.infer<typeof BriefingSectionSchema>;

export const BriefingSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["daily", "weekly", "on-demand"]).default("daily"),
    headline: z.string().min(1).max(400),
    generatedAt: z.string().min(1),
    windowStart: z.string().min(1),
    windowEnd: z.string().min(1),
    sections: z.array(BriefingSectionSchema).max(12).default([]),
    sourceRefs: z.array(WorkspaceProvenanceSchema).max(100).default([]),
  })
  .strict();
export type Briefing = z.infer<typeof BriefingSchema>;

export const OperationalReportSchema = z
  .object({
    periodStart: z.string().min(1),
    periodEnd: z.string().min(1),
    runsCompleted: z.number().int().nonnegative().default(0),
    runsFailed: z.number().int().nonnegative().default(0),
    runsActive: z.number().int().nonnegative().default(0),
    actionsExecuted: z.number().int().nonnegative().default(0),
    actionsDenied: z.number().int().nonnegative().default(0),
    approvalsRequested: z.number().int().nonnegative().default(0),
    approvalsGranted: z.number().int().nonnegative().default(0),
    artifactsCreated: z.number().int().nonnegative().default(0),
    goalsAdvanced: z.number().int().nonnegative().default(0),
    commitmentsKept: z.number().int().nonnegative().default(0),
    commitmentsMissed: z.number().int().nonnegative().default(0),
    attentionSurfaced: z.number().int().nonnegative().default(0),
    attentionDismissed: z.number().int().nonnegative().default(0),
    knowledgeAdded: z.number().int().nonnegative().default(0),
    byDay: z
      .array(
        z
          .object({
            day: z.string().min(1),
            runs: z.number().int().nonnegative(),
            actions: z.number().int().nonnegative(),
            artifacts: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(400)
      .default([]),
  })
  .strict();
export type OperationalReport = z.infer<typeof OperationalReportSchema>;

/** One metric's period-over-period change (deterministic, from stored records). */
export const MetricDeltaSchema = z
  .object({
    metric: z.string().min(1),
    label: z.string().min(1),
    current: z.number(),
    previous: z.number(),
    change: z.number(),
    changePct: z.number().nullable(),
    direction: z.enum(["up", "down", "flat"]),
  })
  .strict();
export type MetricDelta = z.infer<typeof MetricDeltaSchema>;

/** A period compared against the equal-length window before it. */
export const TrendReportSchema = z
  .object({
    current: OperationalReportSchema,
    previous: OperationalReportSchema,
    deltas: z.array(MetricDeltaSchema).max(50),
  })
  .strict();
export type TrendReport = z.infer<typeof TrendReportSchema>;

/* ------------------------------------------------------------------ *
 * Handoff capsules (Home â‡„ SelfImpulse positions)
 * ------------------------------------------------------------------ */

export const SurfaceIdSchema = z.enum(["home", "conversation", "plan", "activity", "controls"]);
export type SurfaceId = z.infer<typeof SurfaceIdSchema>;

export const HandoffCapsuleSchema = z
  .object({
    id: z.string().min(1),
    createdAt: z.string().min(1),
    sourceApp: z.enum(["co-think", "selfimpulse"]).default("co-think"),
    runId: z.string().min(1).nullable().default(null),
    title: z.string().min(1).max(300),
    summary: z.string().min(1).max(8000),
    surface: SurfaceIdSchema.default("conversation"),
    selfimpulseMode: z.enum(["chat", "cowork"]).default("cowork"),
    positions: z.array(z.string().min(1).max(100)).max(50).default([]),
    artifactIds: z.array(z.string().min(1)).max(500).default([]),
    openQuestions: z.array(z.string().min(1).max(1000)).max(50).default([]),
    goalId: z.string().min(1).nullable().default(null),
    expiresAt: z.string().min(1).nullable().default(null),
  })
  .strict();
export type HandoffCapsule = z.infer<typeof HandoffCapsuleSchema>;

/* ------------------------------------------------------------------ *
 * Home overview (aggregate used by the Home surface)
 * ------------------------------------------------------------------ */

export const HomeOverviewSchema = z
  .object({
    generatedAt: z.string().min(1),
    briefing: BriefingSchema.nullable(),
    goals: z.array(GoalSchema).max(100),
    opportunities: z.array(OpportunitySchema).max(100),
    commitments: z.array(CommitmentSchema).max(100),
    attention: z.array(AttentionDecisionSchema).max(100),
    /** Open drift signals across commitments (U3), newest first. */
    driftSignals: z.array(DriftSignalSchema).max(100).default([]),
    /** Recent accepted knowledge claims (E3), newest first. */
    recentClaims: z.array(ContextClaimSchema).max(100).default([]),
    /** Recent notification decisions (§11.4) — the explainable-notifications ledger. */
    notificationDecisions: z.array(NotificationDecisionSchema).max(100).default([]),
    counts: z
      .object({
        activeGoals: z.number().int().nonnegative(),
        openCommitments: z.number().int().nonnegative(),
        newOpportunities: z.number().int().nonnegative(),
        activeRuns: z.number().int().nonnegative(),
        pendingApprovals: z.number().int().nonnegative(),
        openDriftSignals: z.number().int().nonnegative().default(0),
        knowledgeItems: z.number().int().nonnegative().default(0),
      })
      .strict(),
  })
  .strict();
export type HomeOverview = z.infer<typeof HomeOverviewSchema>;

/* ------------------------------------------------------------------ *
 * Receptivity profile (§11.6 learned state, shown on Controls)
 * ------------------------------------------------------------------ */

export const ReceptivityGoalProfileSchema = z
  .object({
    goalId: z.string(),
    counts: z.record(z.string().min(1).max(20), z.number().int().nonnegative()),
    /** 0..1 benefit multiplier; below 1 discounts future suggestions. */
    benefitMultiplier: z.number().min(0).max(1),
    /** Extra minutes added to the defer window after wrong-time dismissals. */
    deferBiasMinutes: z.number().int().nonnegative(),
    /** True when too-frequent dismissals engaged the cooldown. */
    cooldownEngaged: z.boolean(),
  })
  .strict();
export type ReceptivityGoalProfile = z.infer<typeof ReceptivityGoalProfileSchema>;

export const ReceptivityProfileSchema = z
  .object({
    goals: z.array(ReceptivityGoalProfileSchema).max(500),
    /** Global pacing adjustment from too-frequent dismissals, 0.5..1. */
    globalPacingFactor: z.number().min(0).max(1),
  })
  .strict();
export type ReceptivityProfile = z.infer<typeof ReceptivityProfileSchema>;

/* ------------------------------------------------------------------ *
 * Deterministic ids
 * ------------------------------------------------------------------ */

export function workspaceId(prefix: string): string {
  const crypto = globalThis.crypto;
  if (!crypto || typeof crypto.randomUUID !== "function") {
    throw new Error("crypto.randomUUID unavailable");
  }
  return `${prefix}-${crypto.randomUUID()}`;
}
