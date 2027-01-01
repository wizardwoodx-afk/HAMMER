/**
 * SelfImpulse Enterprise Agent Platform
 * =====================================
 * src/core/types.ts — Foundation type system for the whole platform.
 *
 * The architecture follows the AOrchestra four-tuple formalization
 * (arXiv:2602.03786): every agent — orchestrator or sub-agent — is fully
 * described by Φ = (I, C, T, M):
 *   I  Instruction: the objective and success criteria.
 *   C  Context:     the curated working context the agent conditions on.
 *   T  Tools:       the tool set defining the agent's action space.
 *   M  Model:       the underlying model that interacts with the environment.
 *
 * Security-relevant types (NHI identity, delegation chains, policy
 * decisions, audit records) are defined here so that every layer —
 * orchestrator, spawner, proactive engine, connectors, HITL gates —
 * shares one enforcement vocabulary. This is what makes RBAC/ABAC,
 * query-time filtering and immutable auditing compile-time consistent
 * instead of bolted on with `any`.
 *
 * Copyright (c) 2026 SelfImpulse. All rights reserved.
 */

// ---------------------------------------------------------------------------
// SECTION 1. Identity — humans, agents, and non-human identities (NHI)
// ---------------------------------------------------------------------------

/**
 * A human principal inside the enterprise directory.
 * Sourced from SAML/OIDC assertions after SSO validation.
 */
export interface HumanPrincipal {
  /** Immutable directory object id. */
  readonly subjectId: string;
  /** Display name, e.g. "Priya Raman". */
  displayName: string;
  /** Verified email from the IdP assertion. */
  email: string;
  /** Tenant / organization scoping. Multi-tenant isolation unit. */
  tenantId: string;
  /** Directory groups (OIDC `groups` claim / SAML attributes). */
  groups: readonly string[];
  /** Attribute bag used by ABAC policies (department, clearance, region...). */
  attributes: Readonly<Record<string, string | number | boolean>>;
  /** ISO-8601 instant the assertion was validated. */
  authenticatedAt: string;
  /** Authentication method reference: 'saml', 'oidc', 'mfa:webauthn'... */
  amr: readonly string[];
}

/**
 * Agent tier. The MAIN agent is the single root orchestrator; every other
 * agent is spawned by it (directly or transitively) and carries its lineage.
 */
export type AgentTier = 'main' | 'sub';

/**
 * A governed Non-Human Identity (NHI) for an agent, as required by Okta /
 * Entra-style workforce-agent IAM. Agents are NOT service accounts with
 * static keys: they hold short-lived JIT credentials and are registered,
 * inventory-able and revocable.
 */
export interface AgentIdentity {
  /** Stable NHI id, e.g. 'nhi_01JD2Z9K3P...'. */
  readonly agentId: string;
  /** Tier: main orchestrator or spawned sub-agent. */
  tier: AgentTier;
  /** Human-readable name, e.g. 'invoice-recon-worker-3'. */
  name: string;
  /** Role archetype this agent executes (see agents/roles). */
  role: string;
  /** Owning tenant. */
  tenantId: string;
  /** Parent agent id; null only for the main agent. */
  parentAgentId: string | null;
  /** Full ancestry chain, main agent first. Used for depth limits. */
  lineage: readonly string[];
  /** Spawn depth; main = 0. Capped to prevent runaway recursion. */
  depth: number;
  /** Timestamps for NHI inventory and shadow-agent reconciliation. */
  createdAt: string;
  /** Current lifecycle state. */
  status: AgentLifecycleState;
  /** Maximum wall-clock TTL in ms before forced re-credential. */
  credentialTtlMs: number;
  /** Set once revoked — NHI never silently disappears. */
  revokedAt: string | null;
  /** Revocation reason, surfaced in audit log and SIEM stream. */
  revocationReason: string | null;
}

/** Lifecycle of an agent NHI. */
export type AgentLifecycleState =
  | 'registered'    // created, not yet running
  | 'spawning'      // container/sandbox being prepared
  | 'running'       // executing its instruction
  | 'paused'        // human gate open or resource throttle
  | 'succeeded'     // finished with success
  | 'failed'        // finished with terminal failure
  | 'cancelled'     // killed by parent / operator / policy
  | 'revoked';      // NHI revoked (credentials dead)

/**
 * OAuth 2.0 On-Behalf-Of (OBO) token bundle. Every outbound tool call made
 * by an agent carries the *user's* delegated authority, never a god key.
 */
export interface OboToken {
  /** The upstream resource the token is scoped to, e.g. 'salesforce'. */
  audience: string;
  /** Scopes granted — least-privilege, per-tool. */
  scopes: readonly string[];
  /** Short-lived access token (opaque here; vault holds real material). */
  accessTokenRef: string;
  /** Epoch millis when the token expires. JIT-minted, TTL <= 15 min. */
  expiresAtMs: number;
  /** Identity the token acts on behalf of (the human). */
  onBehalfOfSubjectId: string;
  /** The agent identity presenting the token. */
  presentedByAgentId: string;
}

/**
 * One link of a delegation chain: which human authorized which agent to
 * act, through which parent, under which policy decision. The full chain
 * proves "which human initiated every action" end to end.
 */
export interface DelegationLink {
  subjectId: string;        // who delegates
  agentId: string;          // to which agent
  parentAgentId: string | null;
  policyDecisionId: string; // authz decision that permitted the delegation
  validFromMs: number;
  validUntilMs: number;
  scopes: readonly string[];
}

/** Full chain, human first, main agent second, leaf agent last. */
export type DelegationChain = readonly DelegationLink[];

// ---------------------------------------------------------------------------
// SECTION 2. The four-tuple Φ = (I, C, T, M)
// ---------------------------------------------------------------------------

/**
 * I — Instruction. Objective plus explicit, checkable success criteria.
 * Success criteria are evaluated by the verifier before an observation is
 * accepted, which is what keeps sub-agents honest on long horizons.
 */
export interface AgentInstruction {
  /** Imperative objective statement. */
  objective: string;
  /** Checkable success criteria. ALL must evaluate true. */
  successCriteria: readonly SuccessCriterion[];
  /** Constraints the agent must respect (budget, time, forbidden actions). */
  constraints: readonly AgentConstraint[];
  /** Acceptable failure modes and what to do instead. */
  failurePolicy: FailurePolicy;
}

/** A machine-checkable success criterion. */
export interface SuccessCriterion {
  id: string;
  description: string;
  /** How the verifier evaluates this criterion. */
  check: VerificationCheckType;
  /** Typed payload for the check (expected value, file path, URL...). */
  params: Readonly<Record<string, unknown>>;
  /** Whether a human must confirm this criterion (HITL). */
  requiresHumanConfirmation: boolean;
}

export type VerificationCheckType =
  | 'artifact-exists'        // a file/object exists at a path
  | 'artifact-contains'      // artifact content matches expected
  | 'tool-call-succeeded'    // a named tool call returned success
  | 'metric-within-range'    // a numeric metric in [min, max]
  | 'json-path-equals'       // JSON pointer resolves to expected value
  | 'human-confirmed'        // a human approved in an HITL gate
  | 'no-policy-violations';  // zero policy violations recorded

export type AgentConstraint =
  | { kind: 'max-tool-calls'; limit: number }
  | { kind: 'max-cost-usd'; limit: number }
  | { kind: 'deadline-ms'; limit: number }
  | { kind: 'forbidden-tools'; tools: readonly string[] }
  | { kind: 'forbidden-data-classes'; classes: readonly DataClass[] }
  | { kind: 'required-approval-tier'; tier: RiskTier };

/** What an agent should do when a tool call or step fails. */
export interface FailurePolicy {
  /** Global policy for the agent. */
  mode: 'fail-fast' | 'retry-with-backoff' | 'compensate' | 'escalate';
  /** Max retries per failing tool call before mode applies. */
  maxRetries: number;
  /** Backoff base in ms (exponential). */
  backoffBaseMs: number;
  /** Compensating action ids to execute on rollback, in order. */
  compensatingActions: readonly string[];
  /** Escalation target (role of sub-agent or 'hitl-gate'). */
  escalateTo: string;
}

/**
 * C — Context. Curated evidence the agent conditions on. The orchestrator
 * decides what flows in; a sub-agent cannot reach outside its context
 * (context isolation is the core of the spawn model, as in Claude-style
 * subagents and AOrchestra executors).
 */
export interface AgentContext {
  /** Conversation/task thread id this agent belongs to. */
  threadId: string;
  /** Tenant scoping for all data access. */
  tenantId: string;
  /** Curated documents: ids + resolved, pre-authorized content. */
  documents: readonly ContextDocument[];
  /** Compact task memory: prior observations the orchestrator forwarded. */
  forwardedObservations: readonly Observation[];
  /** Environment variables (filtered, no secrets — refs only). */
  environmentRefs: Readonly<Record<string, string>>;
  /** Data residency tag enforced for every outbound call. */
  residencyRegion: ResidencyRegion;
  /** Whether PII/PHI masking is forced before model inference. */
  enforceMasking: boolean;
}

/**
 * A resolved document inside the working context. Content has already
 * passed masking + authorization at query time (field-level), so sub-agents
 * can never see fields their principal may not see.
 */
export interface ContextDocument {
  docId: string;
  source: string;               // connector id, e.g. 'sharepoint'
  classification: DataClass;
  /** Masked, field-filtered content — the only form sub-agents see. */
  content: string;
  checksum: string;
  fetchedAtMs: number;
  /** Field-level authorization decision that produced this content. */
  fieldPolicyDecisionId: string;
}

/** Sensitivity classes used across masking, RBAC and residency. */
export type DataClass =
  | 'public'
  | 'internal'
  | 'confidential'
  | 'pii'
  | 'phi'
  | 'financial'
  | 'credentials'
  | 'regulated-eu';

export type ResidencyRegion = 'eu' | 'us' | 'apac' | 'me' | 'latam' | 'any';

/**
 * T — Tools. A tool set entry binds an MCP tool with a scope requirement;
 * the gateway refuses tool calls whose OBO token lacks the scope.
 */
export interface ToolSetEntry {
  /** Fully-qualified tool id: '<connector>.<tool>'. */
  toolId: string;
  /** Display name. */
  name: string;
  /** What it does — used by the model and by policy authors. */
  description: string;
  /** OAuth scopes the OBO token must carry to invoke it. */
  requiredScopes: readonly string[];
  /** Default risk tier — drives HITL gating. */
  riskTier: RiskTier;
  /** Whether the tool is read-only (cheaper approval paths). */
  readOnly: boolean;
  /** Data classes this tool can return — feeds masking pipeline. */
  emitsDataClasses: readonly DataClass[];
  /** Input schema (JSON-Schema-ish, hand-rolled to stay dependency-free). */
  inputSchema: ToolInputSchema;
  /** Side-effect descriptor for rollback planning. */
  sideEffect: ToolSideEffect;
}

/** Minimal hand-rolled schema descriptor for tool inputs. */
export interface ToolInputSchema {
  type: 'object';
  properties: Readonly<Record<string, ToolProperty>>;
  required: readonly string[];
}

export interface ToolProperty {
  type: 'string' | 'number' | 'boolean' | 'integer' | 'array' | 'object';
  description: string;
  enumValues?: readonly string[];
  items?: ToolProperty;
  default?: unknown;
}

/** What a tool does to the world — required for compensating actions. */
export interface ToolSideEffect {
  kind: 'none' | 'create' | 'update' | 'delete' | 'send' | 'execute';
  /** Whether the effect is reversible by a compensating tool. */
  reversible: boolean;
  /** toolId of the compensating action, if reversible. */
  compensatingToolId?: string;
}

/**
 * M — Model. Describes the underlying model, its data handling guarantees
 * and its cost profile. Model agnosticism is structural: every executor
 * receives M as data, so BYO-model / on-prem routing is just another row.
 */
export interface ModelDescriptor {
  modelId: string;
  provider: string;
  /** Where inference runs — must satisfy the context residency tag. */
  hosting: 'selfimpulse-cloud' | 'byo-cloud' | 'on-premises' | 'vendor-api';
  residency: ResidencyRegion;
  /** Written zero-data-retention / no-training guarantee id (model/bylaws). */
  dataGuaranteeId: string;
  zeroDataRetention: boolean;
  noTrainingOnInputs: boolean;
  /** FinOps: list price per 1K input / output tokens, USD. */
  pricePer1kInputUsd: number;
  pricePer1kOutputUsd: number;
  /** Context window in tokens. */
  contextWindowTokens: number;
  /** Capability tags used by the router. */
  capabilities: readonly (
    | 'chat'
    | 'code'
    | 'vision'
    | 'long-context'
    | 'fast'
    | 'reasoning'
    | 'embedding'
    | 'validator'
  )[];
  /** Whether this model is approved for regulated workloads (HIPAA BAA etc). */
  complianceApprovals: readonly string[];
}

// ---------------------------------------------------------------------------
// SECTION 3. Actions, observations, and orchestrator state
// ---------------------------------------------------------------------------

/**
 * The orchestrator has exactly two actions, per AOrchestra:
 *   Delegate(Φ) — spawn a sub-agent for a subtask
 *   Finish(y)   — emit the final answer
 * Everything else (tool calls) happens inside sub-agents, under their own
 * authorization, sandboxing and audit trails.
 */
export type OrchestratorAction =
  | { kind: 'Delegate'; fourTuple: FourTuple; spawnOptions?: SpawnOptions }
  | { kind: 'Finish'; result: FinalResult };

/** The complete four-tuple Φ. */
export interface FourTuple {
  instruction: AgentInstruction;
  context: AgentContext;
  tools: readonly ToolSetEntry[];
  model: ModelDescriptor;
}

/** Tuning knobs for one delegation. */
export interface SpawnOptions {
  /** Run sub-agents in parallel (default: sequential for determinism). */
  parallel: boolean;
  /** Max concurrent siblings in this batch. */
  maxConcurrency: number;
  /** Sandbox profile the sub-agent must run in. */
  sandboxProfile: SandboxProfileId;
  /** Whether to require HITL gate before this sub-agent's risky tools. */
  requireApprovalFor: RiskTier | 'none';
  /** Label for cost allocation (AI FinOps). */
  costCenter: string;
}

export type SandboxProfileId =
  | 'none'                     // pure reasoning, no code execution
  | 'container-basic'          // containerized, no network
  | 'container-network'       // containerized, egress via gateway only
  | 'microvm'                  // Firecracker-style microVM, snapshot-capable
  | 'legacy-ui'                // browser surface for legacy app automation
  | 'heavymcp';                // heavy MCP tool execution, snapshot-capable

/** Structured observation returned by a sub-agent to the orchestrator. */
export interface Observation {
  /** The sub-agent's NHI id. */
  agentId: string;
  /** The delegation this observation answers. */
  taskId: string;
  /** High-level status. */
  status: 'success' | 'partial' | 'failed' | 'blocked' | 'awaiting-approval';
  /** Concise result summary the orchestrator reasons over (token-cheap). */
  summary: string;
  /** Artifacts produced (file paths, record ids, URLs). */
  artifacts: readonly ArtifactRef[];
  /** Error details if failed. */
  error?: AgentError;
  /** Verified success criteria outcomes. */
  criteriaResults: readonly CriterionResult[];
  /** Tool calls performed (ids only; full traces live in OTel + audit). */
  toolCallIds: readonly string[];
  /** Cost of this sub-agent run, USD. */
  costUsd: number;
  /** Wall-clock duration. */
  durationMs: number;
  /** Policy violations detected during the run (must be 0 for success). */
  policyViolations: readonly PolicyViolation[];
  /** Whether a human approval is pending that unblocks continuation. */
  awaitingApprovalGateId: string | null;
}

export interface ArtifactRef {
  artifactId: string;
  kind: 'file' | 'record' | 'report' | 'dataset' | 'url';
  locator: string;
  checksum: string;
  classification: DataClass;
}

export interface AgentError {
  code: AgentErrorCode;
  message: string;
  /** Tool or step that failed. */
  origin: string;
  retryable: boolean;
  /** Compensation performed already, if any. */
  compensated: boolean;
}

export type AgentErrorCode =
  | 'TOOL_CALL_FAILED'
  | 'POLICY_DENIED'
  | 'HITL_REJECTED'
  | 'SANDBOX_VIOLATION'
  | 'MODEL_TIMEOUT'
  | 'MODEL_REFUSAL'
  | 'CONTEXT_EXHAUSTED'
  | 'BUDGET_EXCEEDED'
  | 'DEADLINE_EXCEEDED'
  | 'DEPENDENCY_FAILED'
  | 'INJECTION_DETECTED'
  | 'RESIDENCY_VIOLATION'
  | 'INTERNAL_ERROR';

export interface CriterionResult {
  criterionId: string;
  passed: boolean;
  evidence: string;
  humanConfirmedBy?: string;
}

export interface PolicyViolation {
  ruleId: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  remediation: string;
  detectedAtMs: number;
}

/** The final result emitted by Finish(y). */
export interface FinalResult {
  answer: string;
  artifacts: readonly ArtifactRef[];
  criteriaResults: readonly CriterionResult[];
  totalCostUsd: number;
  totalDurationMs: number;
}

/** Durable orchestrator state — survives across context windows. */
export interface OrchestratorState {
  threadId: string;
  rootObjective: string;
  /** Decomposed plan. */
  plan: TaskPlan;
  /** Pending, running and finished delegations. */
  tasks: readonly PlanTask[];
  /** Integrated observations so far, newest last. */
  history: readonly Observation[];
  /** Budget consumed so far. */
  costUsd: number;
  /** Started at. */
  startedAtMs: number;
  /** Residency + tenant scoping inherited from the root request. */
  tenantId: string;
  residencyRegion: ResidencyRegion;
}

export interface TaskPlan {
  planId: string;
  goal: string;
  /** Ordered top-level steps. */
  steps: readonly PlanStep[];
  createdAtMs: number;
  revision: number;
}

export interface PlanStep {
  stepId: string;
  description: string;
  /** Deterministic rule or agentic reasoning for this step. */
  control: 'deterministic' | 'agentic' | 'hybrid';
  dependsOn: readonly string[];
  status: 'pending' | 'delegated' | 'done' | 'failed' | 'skipped';
}

export interface PlanTask {
  taskId: string;
  stepId: string;
  fourTuple: FourTuple;
  spawnOptions: SpawnOptions;
  status: 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';
  observation: Observation | null;
  /** Parent task if this is a retry/rework chain. */
  retryOfTaskId: string | null;
  retryCount: number;
}

// ---------------------------------------------------------------------------
// SECTION 4. Authorization vocabulary
// ---------------------------------------------------------------------------

/** Risk tiers driving human-in-the-loop gating. */
export type RiskTier = 'low' | 'medium' | 'high' | 'critical';

/** The effect of a policy decision. */
export type PolicyEffect = 'allow' | 'deny' | 'allow-with-obligations';

/**
 * A policy decision produced by the RBAC/ABAC engine. Every tool call and
 * every query must carry one; decisions are content-addressed by id and
 * referenced from audit records.
 */
export interface PolicyDecision {
  decisionId: string;
  effect: PolicyEffect;
  /** Matched policy ids, most specific last. */
  matchedPolicyIds: readonly string[];
  /** Obligations like 'mask-fields:iban' or 'require-approval:high'. */
  obligations: readonly string[];
  /** For query-time filtering: the allowed field projection. */
  allowedFields: readonly string[] | null; // null = all
  /** Row-level filter expression (ABAC), e.g. 'region == principal.region'. */
  rowFilter: string | null;
  decidedAtMs: number;
  /** Human-readable explanation for audit and debugging. */
  explanation: string;
}

/** Tool invocation record, produced before execution and sealed after. */
export interface ToolInvocation {
  invocationId: string;
  agentId: string;
  toolId: string;
  /** OBO token reference used. */
  oboRef: string;
  /** Input parameters AFTER masking. Raw inputs never leave this struct. */
  params: Readonly<Record<string, unknown>>;
  decision: PolicyDecision;
  /** HITL gate this invocation needed, if any. */
  approvalGateId: string | null;
  startedAtMs: number;
  finishedAtMs: number | null;
  outcome: 'success' | 'failure' | 'denied' | 'pending-approval' | 'rolled-back';
  /** Output AFTER masking. */
  redactedOutput: unknown;
  error?: AgentError;
  /** Cost attribution. */
  costUsd: number;
  costCenter: string;
}

// ---------------------------------------------------------------------------
// SECTION 5. Proactive mode vocabulary (research-backed)
// ---------------------------------------------------------------------------

/**
 * Proactive engine signals, per ProAct (arXiv:2410.12361) and ContextAgent
 * (arXiv:2505.14668): activity streams, calendar, sensory/context signals,
 * idle-time compute windows and environment events.
 */
export type ProactiveSignalKind =
  | 'screen-context'        // ProactiveVA-style UI monitoring
  | 'calendar-event'
  | 'idle-window'            // idle-time compute opportunity (ProAct)
  | 'email-digest'
  | 'ticket-burst'           // ITSM event burst
  | 'ledger-anomaly'         // ERP anomaly detected
  | 'access-review-due'      // IAM housekeeping due
  | 'cost-threshold'         // FinOps threshold crossed
  | 'compliance-deadline'    // EU AI Act / SOC2 reporting deadline
  | 'sensor-context'         // ContextAgent open-world signal
  | 'schedule-cron'
  | 'contract-expiry';

export interface ProactiveSignal {
  signalId: string;
  kind: ProactiveSignalKind;
  source: string;
  /** Normalized, masked payload. */
  payload: Readonly<Record<string, unknown>>;
  observedAtMs: number;
  confidence: number;
  tenantId: string;
}

/**
 * A predicted upcoming need — output of the anticipation model. Mirrors
 * ProAct's "proactive task prediction" stage.
 */
export interface AnticipatedNeed {
  predictionId: string;
  objective: string;
  rationale: string;
  /** Signals that drove the prediction. */
  evidenceSignalIds: readonly string[];
  predictedScore: number;          // 0..1
  /** Autonomy level permitted for executing this need. */
  autonomyLevel: AutonomyLevel;
  /** Risk tier if executed without human confirmation. */
  riskTier: RiskTier;
  /** Suggested four-tuple seed for the sub-agent that would fulfill it. */
  suggestedFourTuple: FourTuple;
}

/**
 * Levels of autonomy for agent certificates, per arXiv:2506.12469
 * ("Levels of Autonomy for AI Agents") — used as internal capability
 * envelope; each proactive execution must present a valid certificate.
 */
export type AutonomyLevel =
  | 'L0-advisory'      // propose only, human executes
  | 'L1-supervised'    // execute after per-action approval
  | 'L2-batched'      // execute a batch, human approves the batch
  | 'L3-supervised-autonomy' // execute, human can interrupt
  | 'L4-full-autonomy';      // execute inside strict guardrails, audited

export interface AutonomyCertificate {
  certificateId: string;
  agentId: string;
  level: AutonomyLevel;
  scope: readonly string[];   // tool categories covered
  issuedByHumanSubjectId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  constraints: readonly AgentConstraint[];
}

/** Proactive decision: accepted, rejected, or deferred by reward model. */
export interface ProactiveJudgement {
  predictionId: string;
  accepted: boolean;
  /** Simulated-human reward score (ProAct reward model), 0..1. */
  rewardScore: number;
  reason: string;
  decidedAtMs: number;
  /** Human override, if a human later corrected the decision. */
  humanOverride: 'none' | 'confirm' | 'reject';
}

// ---------------------------------------------------------------------------
// SECTION 6. Audit + observability vocabulary
// ---------------------------------------------------------------------------

/**
 * Immutable action audit record. Hash-chained: each record embeds the hash
 * of the previous one, giving tamper-evidence without a central writable
 * log. Exported to SIEM via the export API.
 */
export interface ActionAuditRecord {
  sequence: number;
  recordedAtMs: number;
  tenantId: string;
  /** Initiating human — resolved from the delegation chain. */
  initiatingSubjectId: string;
  agentId: string;
  /** 'spawn' | 'tool-call' | 'policy-decision' | 'approval' | 'proactive' | 'crypto' | 'config'. */
  category: AuditCategory;
  action: string;
  /** Exact tool parameters (masked), policy decision id, result digest. */
  details: Readonly<Record<string, unknown>>;
  policyDecisionId: string | null;
  outcome: 'success' | 'failure' | 'denied' | 'pending';
  /** SHA-256 of the previous record's `hash`. */
  prevHash: string;
  /** SHA-256 of canonical(record) + prevHash. */
  hash: string;
}

export type AuditCategory =
  | 'spawn'
  | 'tool-call'
  | 'policy-decision'
  | 'approval'
  | 'proactive'
  | 'crypto'
  | 'config'
  | 'authn'
  | 'erasure'
  | 'residency';

/** OpenTelemetry-compatible span summary (serialized to OTLP). */
export interface TraceSpanSummary {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  startedAtMs: number;
  durationMs: number;
  status: 'unset' | 'ok' | 'error';
  attributes: Readonly<Record<string, string | number | boolean>>;
  /** Cost allocated to this span (AI FinOps). */
  costUsd: number;
  costCenter: string;
}

/** FinOps line item. */
export interface CostLineItem {
  lineItemId: string;
  tenantId: string;
  team: string;
  costCenter: string;
  workflow: string;
  agentId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  toolCostUsd: number;
  modelCostUsd: number;
  totalCostUsd: number;
  recordedAtMs: number;
}

// ---------------------------------------------------------------------------
// SECTION 7. Shared small utilities
// ---------------------------------------------------------------------------

/** Result wrapper used across the platform. */
export type Result<T, E = AgentError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Milliseconds now — injectable in tests via `FakeClock`. */
export interface Clock {
  nowMs(): number;
  iso(): string;
}

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  iso: () => new Date().toISOString(),
};

/** Deterministic id generator — injectable for reproducible tests. */
export interface IdGenerator {
  nextId(prefix: string): string;
}
