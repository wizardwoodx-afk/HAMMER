/**
 * SelfImpulse Enterprise Agent Platform
 * src/index.ts
 *
 * Public API surface. Everything an operator, integrator or enterprise
 * buyer needs to boot the platform: identity, security, orchestration,
 * proactive mode, protocols, connectors, compliance and observability.
 */

// ---------------------------------------------------------------------------
// Core: types, orchestrator, spawner, decomposition, state, verification
// ---------------------------------------------------------------------------
export * from './core/types.js';
export { Orchestrator, DEFAULT_ORCHESTRATOR_CONFIG } from './core/orchestrator.js';
export type { OrchestratorConfig, RunHandle, SubAgentExecutor } from './core/orchestrator.js';
export { SubAgentSpawner } from './core/spawner.js';
export type { SubAgentInstance, SpawnContext, SpawnOutcome } from './core/spawner.js';
export { TaskDecomposer, WORKFLOW_TEMPLATES } from './core/task-decomposer.js';
export type { Decomposition, WorkflowTemplate } from './core/task-decomposer.js';
export { DurableStateStore, InMemoryStatePersistence, Verifier } from './core/state-store.js';
export type { StatePersistence, CheckContext, VerifyOutcome } from './core/state-store.js';

// ---------------------------------------------------------------------------
// Agents: harness, gateway, roles, company
// ---------------------------------------------------------------------------
export { SubAgentHarness, DEFAULT_HARNESS_CONFIG } from './agents/base-sub-agent.js';
export type { ModelAdapter, ModelDecision, ModelDecisionInput, StepRecord, HarnessConfig } from './agents/base-sub-agent.js';
export { ToolGateway, compensatingActionFor } from './agents/tool-gateway.js';
export type { GatewayCallRequest, GatewayCallResult, GatewayExecutor, GatewayCallMeta } from './agents/tool-gateway.js';
export { ROLE_CATALOG, getRole, rolesInDepartment, directReports, roleCanUseTool, autonomyAtLeast, departments, roleCatalogStats } from './agents/roles.js';
export type { AgentRoleDefinition } from './agents/roles.js';
export { COMPANY, buildCompany, flatten, routeObjective, companyWellFormed, staffingPlan, routingTable, roleScopesValid } from './agents/company.js';
export type { CompanyNode } from './agents/company.js';

// ---------------------------------------------------------------------------
// Security: crypto, identity, authz, pii, audit, guardrails, workspace
// ---------------------------------------------------------------------------
export {
  sha256Hex, sha256Bytes, hmacSha256Hex, safeEqualHex, randomHex,
  canonicalJson, hkdfSha256, utf8ByteLength, contentId,
} from './security/crypto/hash.js';
export {
  ENVELOPE_VERSION, encryptString, decryptString, encryptJson, decryptJson,
  wrapDek, unwrapDek, rewrapEnvelope, reencryptString, envelopeIntegrityCheck, buildAad, generateDek,
} from './security/crypto/aes256gcm.js';
export type { EncryptedEnvelope } from './security/crypto/aes256gcm.js';
export { InProcessKms, ROTATION_POLICY, DUAL_CONTROL_QUORUM, isRotationDue } from './security/crypto/key-management.js';
export type { KeyManagementService, KeyMetadata, CreateKeyRequest, KmsAuditSink, KeyState, KeyOrigin } from './security/crypto/key-management.js';
export { E2eEndpoint, E2eSessionRegistry } from './security/crypto/e2e-channel.js';
export type { HandshakePublic, E2eFrame } from './security/crypto/e2e-channel.js';

export { AgentIdentityRegistry, DEFAULT_NHI_LIMITS, isAlive, isTerminal } from './security/identity/nhi.js';
export type { NhiLimits, RegisterAgentRequest, RegistryResult, NhiAuditSink } from './security/identity/nhi.js';
export { OboAuthority, DelegationService, OBO_TTL_CAP_MS } from './security/identity/obo.js';
export type { OboMintRequest, OboValidation } from './security/identity/obo.js';
export { OidcValidator, SamlValidator, NonceCache, tenantIsolationOk, sessionFresh, assertionFingerprint, constantTimeEquals } from './security/identity/sso.js';
export type { OidcIdToken, OidcClientConfig, SamlAssertion, SamlClientConfig, SsoValidation, SignatureVerifier } from './security/identity/sso.js';

export { PolicyEngine, BASELINE_POLICY_PACK, evaluateCondition } from './security/authz/policy-engine.js';
export type { PolicyRule, PolicyAction, AuthorizationRequest, ResourceContext, EnvironmentContext } from './security/authz/policy-engine.js';

export {
  PiiMasker, DETECTORS, luhnValid, ibanValid,
  DEFAULT_RESIDENCY_POLICIES, modelResidencyOk, ErasureRegistry,
} from './security/pii/masker.js';
export type { PiiDetector, PiiSpan, MaskResult, ResidencyPolicy, StoredPersonalData } from './security/pii/masker.js';

export { AuditLog, SiemExporter, sanitizeAuditDetails, GENESIS_HASH } from './security/audit/audit-log.js';
export type { AuditAppend, SiemExportBatch, SiemWebhookConfig } from './security/audit/audit-log.js';

export {
  scanForInjection, wrapUntrusted, untrustedWrappersBalanced,
  validateOutput, checkGrounding, sanitizeToolResponse, validateAgentCard,
  UNTRUSTED_OPEN, UNTRUSTED_CLOSE,
} from './security/guardrails/injection-guard.js';
export type { InjectionScanResult, OutputGuardConfig, OutputGuardResult, GroundingClaim, FlaggedSpan, InjectionSignal } from './security/guardrails/injection-guard.js';

export { SecureWorkspace, validateWorkspacePath, quotaPercentUsed, DEFAULT_QUOTA_BYTES } from './security/secure-workspace.js';
export type { WorkspaceFileMeta, WriteOptions, WorkspaceError, WorkspaceResult } from './security/secure-workspace.js';

// ---------------------------------------------------------------------------
// HITL: approval gates + rollback
// ---------------------------------------------------------------------------
export {
  ApprovalGateManager, RollbackEngine, buildRollbackPlan, needsApproval, tierAtLeast, maxTier, DEFAULT_APPROVAL_POLICY,
} from './hitl/approval-gates.js';
export type { ApprovalGate, ApprovalPolicy, CompensatingAction, GateDecision, RollbackStepResult } from './hitl/approval-gates.js';

// ---------------------------------------------------------------------------
// Proactive mode
// ---------------------------------------------------------------------------
export {
  PerceptionBuffer, RuleBasedAnticipation, ProactiveRewardModel,
  AutonomyAuthority, ProactiveEngine, featuresFor, normalizeTemplate, INITIAL_WEIGHTS,
} from './proactive/engine.js';
export type {
  AnticipationModel, ProactiveOutcome,
  AnticipationWeights, RewardModelFeatures, ProactiveEngineConfig, PerceptionBufferConfig,
} from './proactive/engine.js';
export type { AnticipatedNeed, ProactiveJudgement } from './core/types.js';

// ---------------------------------------------------------------------------
// Protocols: MCP, A2A, governed gateway
// ---------------------------------------------------------------------------
export {
  McpClient, McpServer, InProcessTransport, mcpToolToToolSetEntry, toolSetEntryToMcp, objectSchema, MCP_METHODS,
} from './protocols/mcp/client.js';
export type { McpToolDescriptor, McpResourceDescriptor, McpPromptDescriptor, McpServerTool, JsonRpcRequest, JsonRpcResponse, McpTransport } from './protocols/mcp/client.js';
export {
  validateCard, A2aTaskRegistry, mapInboundPrincipal, a2aSkillToToolSetEntry, A2A_WELL_KNOWN_PATH,
} from './protocols/a2a/agent-card.js';
export type { A2aAgentCard, A2aCapability, A2aAuthScheme, A2aSkill, A2aTask, A2aArtifact, A2aTaskState, CardValidationResult, InboundDelegationAssertion, InboundMappingResult } from './protocols/a2a/agent-card.js';
export { McpGovernedGateway } from './protocols/gateway/mcp-gateway.js';
export type { GovernedConnectorRegistration, RouteDecision } from './protocols/gateway/mcp-gateway.js';

// ---------------------------------------------------------------------------
// Sandbox isolation
// ---------------------------------------------------------------------------
export {
  ReferenceSandboxRuntime, evaluateEgress, SANDBOX_LIMITS, COLD_START_TARGETS_MS, prewarmPlan, GATEWAY_ONLY_EGRESS,
} from './sandbox/isolation.js';
export type { SandboxLimits, SandboxHandle, ExecutionRequest, ExecutionResult, SandboxSnapshot, EgressRule, SandboxRuntime } from './sandbox/isolation.js';

// ---------------------------------------------------------------------------
// Observability: tracing, FinOps, shadow agents, legacy UI
// ---------------------------------------------------------------------------
export { TraceCollector, FinOpsLedger, clusterFailures } from './observability/tracing.js';
export type { MutableSpan, CostAllocationReport, BudgetAlert, FailureCluster } from './observability/tracing.js';
export { ShadowAgentScanner, LegacyUiExecutor } from './observability/shadow-agents.js';
export type { DiscoveredAccount, ShadowFinding, ShadowVerdict, UiStep, UiScript, UiStepResult } from './observability/shadow-agents.js';

// ---------------------------------------------------------------------------
// Model router + adapters
// ---------------------------------------------------------------------------
export { ModelRouter, REFERENCE_MODEL_CATALOG, buildPortableExport, fourTupleModelGuaranteesOk } from './model/router.js';
export type { RoutingRequest, RoutingResult, PortableExportBundle } from './model/router.js';
export { BaseVendorAdapter, RETRY_POLICY, estimateTokens, computeCostUsd } from './model/adapters/base.js';
export type { CompletionRequest, CompletionUsage, CompletionOutcome, VendorTransport } from './model/adapters/base.js';
export { OpenAiCompatibleAdapter, OpenAiCompatibleAdapterTransport } from './model/adapters/openai.js';
export { AnthropicAdapter, AnthropicAdapterTransport } from './model/adapters/anthropic.js';
export { MistralAdapter, MistralAdapterTransport } from './model/adapters/mistral.js';
export { GoogleGeminiAdapter, GoogleGeminiAdapterTransport } from './model/adapters/google-gemini.js';
export { BedrockAdapter, BedrockAdapterTransport } from './model/adapters/bedrock.js';
export { OnPremOpenAdapter, OnPremOpenAdapterTransport } from './model/adapters/onprem-open.js';

// ---------------------------------------------------------------------------
// Compliance frameworks
// ---------------------------------------------------------------------------
export {
  SOC2_CATALOG, ISO27001_CATALOG, ISO42001_CATALOG, NIST_AIRMF_CATALOG,
  GDPR_CATALOG, HIPAA_CATALOG, EU_AI_ACT_CATALOG, ALL_FRAMEWORKS,
  evaluateReadiness, fullComplianceScan, REFERENCE_DEPLOYMENT_EVIDENCE,
  aiDisclosureRequired, AI_DISCLOSURE_TEXTS,
} from './compliance/frameworks.js';
export type { ControlRef, FrameworkCatalog, ReadinessReport, ControlStatus, DeploymentEvidence } from './compliance/frameworks.js';

// ---------------------------------------------------------------------------
// Compliance: retention, erasure, privacy primitives, typed errors
// ---------------------------------------------------------------------------
export {
  RETENTION_CLASSES, RETENTION_DEFAULTS_MS, RetentionPolicy,
} from './compliance/retention.js';
export type {
  RetentionClass, RetentionItem, RetentionDecision, RetentionSweep, RetentionDecideOptions,
} from './compliance/retention.js';
export { ErasureLedger } from './compliance/erasure.js';
export type {
  ErasureStatus, ErasureTerminalStatus, ErasureRequest, FileErasureOptions, CompleteErasureOptions, ErasureStats,
} from './compliance/erasure.js';
export {
  maskFormatPreserving, redactSpansPreservingFormat, pseudonymize, pseudonymizeEmail, subjectReference,
} from './compliance/privacy.js';
export type {
  FormatPreservingMaskOptions, TextSpan, PseudonymizeOptions, PseudonymizeEmailOptions,
} from './compliance/privacy.js';
export { ComplianceError } from './compliance/errors.js';
export type { ComplianceErrorCode } from './compliance/errors.js';

// ---------------------------------------------------------------------------
// Use case packs
// ---------------------------------------------------------------------------
export {
  USE_CASE_PACKS, FINANCE_RECON_PACK, SECOPS_PACK, CUSTOMER_SERVICE_PACK, COMPLIANCE_REVIEW_PACK,
  seedFourTuple, evaluateDeterministicRules, checkRefundEntitlement, checkPatchEntitlement,
  observationMatchesPack, principalMayRunPack, PACK_ENTITLEMENT_ROLES,
} from './usecases/index.js';
export type { UseCasePack, UseCaseStepTemplate, DeterministicRule, EntitlementDecision } from './usecases/index.js';

// ---------------------------------------------------------------------------
// Connectors (public bootstrap helpers)
// ---------------------------------------------------------------------------
export { CONNECTOR_IDS } from './connectors/index.js';
