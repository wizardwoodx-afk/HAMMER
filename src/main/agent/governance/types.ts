/**
 * SelfImpulse Proprietary Governance, Intent Contract, Preflight & Outcome Passport Types.
 */

export type PolicyVerdict = 'allow' | 'ask' | 'deny'

export type ActionClass =
  | 'read'
  | 'search'
  | 'draft'
  | 'write'
  | 'delete'
  | 'execute'
  | 'network'
  | 'external_send'

export interface CompiledPolicyRule {
  id: string
  rawText: string
  verdict: PolicyVerdict
  actionClasses: ActionClass[]
  toolPatterns: string[]
  targetPatterns: string[]
  createdAt: string
}

export interface ActionHistoryEntry {
  id: string
  toolName: string
  actionClass: ActionClass
  target?: string
  timestamp: string
}

export interface PolicyBacktestResult {
  rule: CompiledPolicyRule
  totalEvaluated: number
  wouldAllow: number
  wouldAsk: number
  wouldDeny: number
  affectedActions: Array<{
    id: string
    toolName: string
    target?: string
    verdict: PolicyVerdict
  }>
}

export interface ConversationAllowance {
  taskId: string
  allowedTools: string[]
  allowedPaths: string[]
  maxTokens: number
  usedTokens: number
  expiresAt: string
  revoked: boolean
}

export interface SkippedToolNotice {
  toolName: string
  reason: string
  ruleId?: string
}

export interface IntentContract {
  contractId: string
  revision: number
  taskId: string
  goalStatement: string
  allowedActions: ActionClass[]
  forbiddenActions: ActionClass[]
  resourceScope: string[]
  maxTokens: number
  approvalCheckpoints: ActionClass[]
  acceptanceCriteria: string[]
  contractHash: string
  createdAt: string
}

export interface PreflightSimulation {
  previewHash: string
  toolName: string
  actionClass: ActionClass
  affectedTargets: string[]
  predictedEffect: string
  blastRadiusScore: number // 0..100
  reversible: boolean
  riskSignals: string[]
}

export interface OutcomePassport {
  passportId: string
  taskId: string
  status: 'completed' | 'partial' | 'failed' | 'denied'
  intentContractId: string
  intentContractHash: string
  actions: {
    reads: number
    writes: number
    executes: number
    denied: number
  }
  policyDecisions: {
    allow: number
    ask: number
    deny: number
  }
  artifacts: string[]
  uncertainties: string[]
  manifestHash: string
  issuedAt: string
}
