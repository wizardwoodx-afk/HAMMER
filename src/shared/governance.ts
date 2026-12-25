/**
 * Enterprise control-plane contracts shared by the main process and renderer.
 * Defaults deliberately preserve the existing desktop behaviour: new tasks are
 * Executors and data-loss prevention is opt-in.
 */

import { AUTONOMY_CAPABILITIES, CAPABILITY_SETTINGS, type CapabilityOverrides } from './capabilityPolicy'

export type AgentRole = 'executor' | 'researcher' | 'viewer' | 'custom'
export type AgentCapability = 'read' | 'write' | 'execute' | 'network' | 'delegate'
export type AgentRiskCeiling = 'low' | 'medium' | 'high'

export interface CustomAgentPolicy {
  capabilities: AgentCapability[]
  maxRisk: AgentRiskCeiling
  /** Empty means every tool allowed by the capabilities. Supports `*`. */
  toolAllowlist: string[]
  /** Deny rules always win. Supports `*`. */
  toolDenylist: string[]
}

export type DlpMode = 'off' | 'redact' | 'block'
export type SensitiveDataCategory =
  | 'api-key'
  | 'private-key'
  | 'jwt'
  | 'secret'
  | 'email'
  | 'credit-card'
  | 'phone'

export interface DlpSettings {
  mode: DlpMode
  categories: SensitiveDataCategory[]
}

export interface ApprovalEscalationSettings {
  enabled: boolean
  requireDualApprovalForHighRisk: boolean
  escalationRole: 'admin' | 'security_officer' | 'lead_engineer'
}

export interface GovernanceSettings {
  /** Assigned to newly created tasks. Existing tasks keep their own role. */
  defaultRole: AgentRole
  /** The shared definition used by tasks whose role is `custom`. */
  custom: CustomAgentPolicy
  dlp: DlpSettings
  /** When enabled, restricts LLM and tools strictly to local 127.0.0.1/localhost endpoints. */
  airGappedSovereign?: boolean
  /** Enterprise multi-party & role-tiered escalation for high-risk destructive actions. */
  approvalEscalation?: ApprovalEscalationSettings
  /**
   * Advanced permissions: per-capability Allow / Ask / Block overrides on top
   * of the autonomy mode's defaults. A `block` here is never lifted by a mode.
   */
  capabilityOverrides?: CapabilityOverrides
}

export interface DlpFindingSummary {
  category: SensitiveDataCategory
  count: number
}

export interface DlpInspection {
  total: number
  findings: DlpFindingSummary[]
  redacted: string
}

export const ALL_SENSITIVE_DATA_CATEGORIES: SensitiveDataCategory[] = [
  'api-key',
  'private-key',
  'jwt',
  'secret',
  'email',
  'credit-card',
  'phone'
]

export const DEFAULT_GOVERNANCE_SETTINGS: GovernanceSettings = {
  defaultRole: 'executor',
  custom: {
    capabilities: ['read', 'write', 'execute', 'network', 'delegate'],
    maxRisk: 'high',
    toolAllowlist: [],
    toolDenylist: []
  },
  dlp: {
    mode: 'off',
    categories: ALL_SENSITIVE_DATA_CATEGORIES.filter((category) => category !== 'phone')
  },
  airGappedSovereign: false,
  approvalEscalation: {
    enabled: true,
    requireDualApprovalForHighRisk: false,
    escalationRole: 'admin'
  },
  capabilityOverrides: {}
}

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  executor: 'Executor',
  researcher: 'Researcher',
  viewer: 'Viewer',
  custom: 'Custom'
}

export const SENSITIVE_DATA_LABELS: Record<SensitiveDataCategory, string> = {
  'api-key': 'API keys & tokens',
  'private-key': 'Private keys',
  jwt: 'JSON web tokens',
  secret: 'Passwords & secret fields',
  email: 'Email addresses',
  'credit-card': 'Payment cards',
  phone: 'Phone numbers'
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function allowedValues<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: readonly T[]
): T[] {
  if (!Array.isArray(value)) return [...fallback]
  return [...new Set(value.filter((item): item is T => allowed.includes(item as T)))]
}

function stringList(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback]
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => item.slice(0, 200))
    )
  ].slice(0, 200)
}

export function normalizeAgentRole(
  input: unknown,
  fallback: AgentRole = 'executor'
): AgentRole {
  return input === 'executor' || input === 'researcher' || input === 'viewer' || input === 'custom'
    ? input
    : fallback
}

/** Treat persisted settings and renderer IPC as untrusted input. */
export function normalizeGovernanceSettings(
  input: unknown,
  fallback: GovernanceSettings = DEFAULT_GOVERNANCE_SETTINGS
): GovernanceSettings {
  const root = record(input)
  const custom = record(root.custom)
  const dlp = record(root.dlp)
  const overridesRecord = record(root.capabilityOverrides)
  const capabilities: AgentCapability[] = ['read', 'write', 'execute', 'network', 'delegate']
  const risks: AgentRiskCeiling[] = ['low', 'medium', 'high']
  const modes: DlpMode[] = ['off', 'redact', 'block']
  const capabilityOverrides: CapabilityOverrides = {}
  for (const capability of AUTONOMY_CAPABILITIES) {
    const value = overridesRecord[capability]
    if (CAPABILITY_SETTINGS.includes(value as never)) {
      capabilityOverrides[capability] = value as CapabilityOverrides[typeof capability]
    }
  }
  const escalation = record(root.approvalEscalation)
  const escalationEnabled = escalation.enabled
  const escalationDualApproval = escalation.requireDualApprovalForHighRisk
  const escalationRoleValue = escalation.escalationRole
  const escalationRole =
    escalationRoleValue === 'admin' ||
    escalationRoleValue === 'security_officer' ||
    escalationRoleValue === 'lead_engineer'
      ? escalationRoleValue
      : (fallback.approvalEscalation?.escalationRole ?? 'admin')

  return {
    defaultRole: normalizeAgentRole(root.defaultRole, fallback.defaultRole),
    custom: {
      capabilities: allowedValues(custom.capabilities, capabilities, fallback.custom.capabilities),
      maxRisk: risks.includes(custom.maxRisk as AgentRiskCeiling)
        ? (custom.maxRisk as AgentRiskCeiling)
        : fallback.custom.maxRisk,
      toolAllowlist: stringList(custom.toolAllowlist, fallback.custom.toolAllowlist),
      toolDenylist: stringList(custom.toolDenylist, fallback.custom.toolDenylist)
    },
    dlp: {
      mode: modes.includes(dlp.mode as DlpMode) ? (dlp.mode as DlpMode) : fallback.dlp.mode,
      categories: allowedValues(
        dlp.categories,
        ALL_SENSITIVE_DATA_CATEGORIES,
        fallback.dlp.categories
      )
    },
    airGappedSovereign: typeof root.airGappedSovereign === 'boolean' ? root.airGappedSovereign : (fallback.airGappedSovereign ?? false),
    approvalEscalation: {
      enabled: typeof escalationEnabled === 'boolean' ? escalationEnabled : (fallback.approvalEscalation?.enabled ?? true),
      requireDualApprovalForHighRisk: typeof escalationDualApproval === 'boolean' ? escalationDualApproval : (fallback.approvalEscalation?.requireDualApprovalForHighRisk ?? false),
      escalationRole
    },
    capabilityOverrides
  }
}

export const GOVERNANCE_IPC = {
  inspect: 'governance:inspect-dlp'
} as const
