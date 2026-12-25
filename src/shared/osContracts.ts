export type VaultMode = 'personal' | 'work'
export type RoutingTier = 'system1_fast' | 'system2_spiral' | 'compiled_dag'
export type PrivacyTier = 'tier1_local' | 'tier2_redacted_cloud' | 'tier3_confidential_tee'
export type TaintLabel =
  | 'USER_TRUSTED'
  | 'LOCAL_PRIVATE'
  | 'UNTRUSTED_WEB'
  | 'UNTRUSTED_EMAIL'
  | 'UNTRUSTED_TOOL'

export type ImpasseCode =
  | 'MISSING_EXTERNAL_DATA'
  | 'AMBIGUOUS_GOAL'
  | 'BLIND_SPOT_HIT'
  | 'WRONG_MENTAL_MODEL'
  | 'STRATEGY_FLAW'
  | 'TOOL_AUTH_OR_SCHEMA_DRIFT'
  | 'TAINT_VIOLATION'
  | 'BUDGET_EXHAUSTED'

export type ThoughtArchitectureId =
  | 'circle'
  | 'bubble'
  | 'double_bubble'
  | 'tree'
  | 'brace'
  | 'flow'
  | 'multi_flow'
  | 'bridge'
  | 'timeline'
  | 'cluster'
  | 'feedback_loop'
  | 'constellation'
  | 'spectrum'
  | 'tension'
  | 'layer'
  | 'open_field'

export interface ThoughtArchitectureSpec {
  id: ThoughtArchitectureId
  name: string
  family: 'thinking_map' | 'visual_structure'
  reveals: string
  hides: string
  counterCheckPrompt: string
}

export type CognitiveBiasId =
  | 'confirmation'
  | 'anchoring'
  | 'availability'
  | 'sunk_cost'
  | 'dunning_kruger'
  | 'halo'
  | 'framing'
  | 'recency'
  | 'self_serving'
  | 'bandwagon'
  | 'optimism'
  | 'negativity'
  | 'endowment'

export interface BiasCheckResult {
  bias: CognitiveBiasId
  triggered: boolean
  mitigation: string
}

export interface CognitiveTaskState {
  taskId: string
  vault: VaultMode
  stage: 0 | 1 | 2 | 3 | 4 | 5 | 6
  routingTier: RoutingTier
  rawProblemStatement: string
  desiredOutcomeSpec: string
  clarity?: {
    clusters: string[]
    top3: string[]
    explicitNos: string[]
    sixWProbes: Array<{ axis: 'WHO' | 'WHAT' | 'WHERE' | 'WHEN' | 'WHY' | 'HOW'; question: string; answer: string }>
  }
  thoughtArchitecture?: {
    id: ThoughtArchitectureId
    name: string
    reveals: string
    hides: string
    blindSpotAudit: string
  }
  splitBrain?: {
    divergent: string[]
    lateralReframe?: string
    selected: string
    planB: string
    planC: string
  }
  criticVerdict?: {
    passed: boolean
    biasesChecked: CognitiveBiasId[]
    flaggedBiases: BiasCheckResult[]
    preMortemRisks: string[]
    worldModelPrediction: string
  }
  strikeCount: number
  lastImpasse?: {
    code: ImpasseCode
    targetStage: 1 | 2 | 3 | 'human'
    reason: string
  }
  milestones: string[]
}

export interface CanonicalSwarmState {
  swarmId: string
  vault: VaultMode
  authoritativeVersion: number
  delegationDepth: number
  maxDepth: number
  handoffHistory: Array<{
    from: string
    to: string
    schemaId: string
    digest: string
    at: string
  }>
  proposals: Array<{
    id: string
    authorNhId: string
    status: 'pending' | 'accepted' | 'rejected'
    artifact: unknown
  }>
  spentUsd: number
  budgetCapUsd: number
  spentTokens: number
  tokenCap: number
}

export interface VaultMemoryFact {
  id: string
  vault: VaultMode
  subject: string
  predicate: string
  object: string
  validFrom: string
  validTo: string | null
  supersededBy: string | null
  sourceId: string
  taint: TaintLabel
  quarantined: boolean
  locked: boolean
}

export interface ProvenanceEntry {
  seq: number
  ts: string
  vault: VaultMode
  actorNhId: string
  action: string
  sourceIds: string[]
  prevHash: string
  hash: string
  sigEd25519?: string
}

export interface TrustedSurfaceProposal {
  proposalId: string
  taskId: string
  vault: VaultMode
  action: string
  cowDiffSummary: string
  preMortemRisks: string[]
  planB: string
  ap2Mandate?: {
    merchant: string
    maxAmountUsd: number
    currency: string
    expiresAt: string
  }
  hostSignature: string
  signatureAlg?: 'ed25519' | 'hmac-sha256'
  publicKeyPem?: string
  expiresAt: string
}

export interface DistilledWorkflow {
  id: string
  vault: VaultMode
  name: string
  inputSchemaJson: string
  outputSchemaJson: string
  steps: Array<{
    id: string
    toolId: string
    argsTemplate: Record<string, unknown>
  }>
  shadowDryRunPassed: boolean
  active: boolean
}

export interface EnterprisePolicyBundle {
  bundleId: string
  policyVersion?: number
  allowedDomains: string[]
  allowedMcpServers: string[]
  approvedProviders?: string[]
  requirePiiRedaction: boolean
  enforceAirgap: boolean
  autonomousSpendCapUsd: number
  dailyTokenCap?: number
  auditRetentionDays: number
  signature: string
  signatureAlg?: 'ed25519' | 'hmac-sha256'
  publicKeyPem?: string
}

export type EnterpriseRole = 'viewer' | 'operator' | 'approver' | 'security_admin'

export interface NhiManifest {
  nhiId: string
  role: EnterpriseRole
  allowedCapabilities: string[]
  maxSpendUsd: number
}

export interface OidcSessionInfo {
  authenticated: boolean
  subject: string
  email: string
  role: EnterpriseRole
  orgId: string
  expiresAtIso: string
  locked: boolean
  idleTimeoutMs: number
  lastActivityAtMs: number
}

export interface DeletionCertificate {
  certId: string
  vault: VaultMode
  sourceId: string
  deletedCount: number
  issuedAt: string
  sigEd25519: string
  publicKeyPem: string
}

export interface HumanOnlyTask {
  id: string
  vault: VaultMode
  title: string
  status: 'pending' | 'signed_off' | 'rejected'
  assigneeRole: EnterpriseRole
  createdAt: string
  signedOffBy?: string
  sigEd25519?: string
}

export type ToolFailureClass =
  | 'auth_decay'
  | 'rate_limit'
  | 'schema_drift'
  | 'timeout'
  | 'network_unavailable'
  | 'invalid_args'

export interface SpanRecord {
  spanId: string
  traceId: string
  parentSpanId?: string
  vault: VaultMode
  name: string
  startedAtMs: number
  durationMs: number
  tokens?: number
  costUsd?: number
  status: 'ok' | 'error'
  errorClass?: ToolFailureClass
}
