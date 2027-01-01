/**
 * Connector operation policy: Allow / Ask / Block.
 *
 * This is a policy seam, not an executor. It answers one question - "may this
 * agent call this connector operation, and does a human have to approve it?" -
 * and nothing else. No connector is contacted here.
 *
 * Rules come from three scopes:
 *   • workspace  - `match` is fully qualified: `gmail.send_email`
 *   • connector  - `match` is relative to the connector: `send_*`
 *   • agent      - `match` is fully qualified, narrows one agent's grant
 *
 * When several rules match, the STRICTEST wins: Block > Ask > Allow. Order and
 * specificity do not weaken a guardrail. With no matching rule the resolved
 * default applies: agent connector default, then connector default, then the
 * workspace default.
 */
import type {
  TriggerManifest,
  ConnectorAction,
  ConnectorPolicyRule
} from './schemas'

export type TriggerPolicyScope = 'workspace' | 'connector' | 'agent'

export interface TriggerPolicyMatch {
  match: string
  action: ConnectorAction
  scope: TriggerPolicyScope
}

export interface TriggerPolicyResolution {
  action: ConnectorAction
  source: 'rule' | 'agent-default' | 'connector-default' | 'workspace-default'
  /** Every matching rule, in scope order. Kept for audit and tests. */
  matches: readonly TriggerPolicyMatch[]
}

/**
 * Glob match: `*` matches any run of characters, anchored, case-insensitive.
 * No other metacharacter is special.
 */
export function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(value)
}

const STRICTNESS: Record<ConnectorAction, number> = { allow: 1, ask: 2, block: 3 }

export interface ResolveConnectorPolicyInput {
  connectorId: string
  operation: string
  workspaceDefault: ConnectorAction
  connectorDefault?: ConnectorAction
  agentDefault?: ConnectorAction
  workspaceRules?: readonly ConnectorPolicyRule[]
  connectorRules?: readonly ConnectorPolicyRule[]
  agentRules?: readonly ConnectorPolicyRule[]
}

/** Pure resolver. Block beats Ask beats Allow; defaults apply only with no match. */
export function resolveConnectorOperationPolicy(
  input: ResolveConnectorPolicyInput
): TriggerPolicyResolution {
  const qualified = `${input.connectorId}.${input.operation}`
  const matches: TriggerPolicyMatch[] = []
  const collect = (
    scope: TriggerPolicyScope,
    rules: readonly ConnectorPolicyRule[] | undefined,
    subject: string
  ): void => {
    for (const rule of rules ?? []) {
      if (globMatches(rule.match, subject)) {
        matches.push({ match: rule.match, action: rule.action, scope })
      }
    }
  }
  collect('workspace', input.workspaceRules, qualified)
  collect('connector', input.connectorRules, input.operation)
  collect('agent', input.agentRules, qualified)

  if (matches.length > 0) {
    let strictest: ConnectorAction = 'allow'
    for (const match of matches) {
      if (STRICTNESS[match.action] > STRICTNESS[strictest]) strictest = match.action
    }
    return { action: strictest, source: 'rule', matches }
  }

  if (input.agentDefault !== undefined) {
    return { action: input.agentDefault, source: 'agent-default', matches }
  }
  if (input.connectorDefault !== undefined) {
    return { action: input.connectorDefault, source: 'connector-default', matches }
  }
  return { action: input.workspaceDefault, source: 'workspace-default', matches }
}

export interface ConnectorPolicyQuery {
  agentId: string
  connectorId: string
  operation: string
}

/**
 * Assemble the resolver input from one manifest revision. Throws when the
 * agent or connector is not declared - callers are expected to have validated
 * the references when the manifest loaded.
 */
export function resolveManifestConnectorPolicy(
  manifest: TriggerManifest,
  query: ConnectorPolicyQuery
): TriggerPolicyResolution {
  const agent = manifest.agents.find((candidate) => candidate.id === query.agentId)
  if (!agent) throw new Error(`Unknown agent "${query.agentId}".`)
  const connector = manifest.connectors.find((candidate) => candidate.id === query.connectorId)
  if (!connector) throw new Error(`Unknown connector "${query.connectorId}".`)
  return resolveConnectorOperationPolicy({
    connectorId: connector.id,
    operation: query.operation,
    workspaceDefault: manifest.permissions.defaultAction,
    connectorDefault: connector.defaultAction,
    agentDefault: agent.permissions.connectors[connector.id],
    workspaceRules: manifest.permissions.operations,
    connectorRules: connector.operations,
    agentRules: agent.permissions.operations
  })
}
