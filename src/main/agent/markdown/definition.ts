import type { MarkdownAgentSpec } from './types'
import type { SubagentRoleDefinition, SubagentToolCategory } from '../subagents/roles'

/**
 * Map a spec's tool patterns to the app's read-only sub-agent categories.
 * Enterprise tools are connector-shaped (`sap.*`, `salesforce.*`, ...); the
 * mapping is deliberately conservative: it grants what a connector can read,
 * never shell, browser control, or vault access.
 */
export function toolsToCategories(tools: readonly string[]): SubagentToolCategory[] {
  const patterns = tools.join(' ').toLowerCase()
  const categories = new Set<SubagentToolCategory>(['read'])

  if (/(browser|web|search|fetch|http|url)/.test(patterns)) categories.add('web')
  if (/(doc|document|sheet|drive|confluence|notion|wiki|file|pdf|slack|gmail|outlook|mail)/.test(patterns)) {
    categories.add('documents')
  }
  if (/(shell|exec|command|terminal|script)/.test(patterns)) categories.add('shell')
  if (patterns === '*' || /(connector|crm|erp|helpdesk|database|sql|calendar|task|ticket|issue|repo|git|code)/.test(patterns)) {
    categories.add('workspace')
  }

  return [...categories]
}

/**
 * Build the runtime role definition for a markdown spec. The app's shared
 * guardrails are injected by the caller so this module stays free of a
 * runtime import cycle (roles.ts owns the constants and consumes this builder).
 */
export function createMarkdownRoleDefinition(
  spec: MarkdownAgentSpec,
  commonGuardrails: readonly string[],
  authorityGuardrails: readonly string[]
): SubagentRoleDefinition {
  const guardrails = [
    ...commonGuardrails,
    ...authorityGuardrails,
    `Stay within the tool scope: ${spec.tools.join(', ')}.`,
    `Autonomy ceiling: ${spec.autonomy}. Highest allowed risk tier: ${spec.riskCeiling}.`
  ]

  const systemPrompt = [
    `# ${spec.title}`,
    '',
    spec.body,
    '',
    '## Runtime guardrails',
    ...guardrails.map((guardrail) => `- ${guardrail}`),
    '',
    '## Tool scope',
    ...spec.tools.map((tool) => `- \`${tool}\``),
    '',
    '## Report contract',
    'Summary, then numbered findings: action, observation, evidence, and remaining risk. Never claim an approval, a tool result, or a verification the observation does not support.'
  ].join('\n')

  return {
    id: spec.id,
    label: spec.title,
    tier: 'domain',
    scope: [spec.mission, ...spec.successCriteria],
    reportContract:
      'Summary, then findings: action, observation, evidence, and remaining risk.',
    guardrails,
    systemPrompt,
    toolCategories: toolsToCategories(spec.tools),
    maxTurns: 4,
    maxTokens: 2400
  }
}