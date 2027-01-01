import { describe, expect, it } from 'vitest'
import {
  AUTHORITY_GUARDRAILS,
  COMMON_GUARDRAILS,
  LEAD_GUARDRAILS,
  SUBAGENT_ROLES,
  SUBAGENT_ROLE_IDS,
  getEnterpriseRoleDefinition,
  getRole,
  isSubagentRole,
  listEnterpriseRoles,
  listRoles,
  resolveToolCategories
} from './roles'

describe('sub-agent roles', () => {
  it('defines the staff: three core workers, one lead, seven domain experts', () => {
    expect(SUBAGENT_ROLE_IDS).toEqual([
      'research',
      'verify',
      'analyze',
      'lead',
      'engineering',
      'security',
      'finance',
      'legal',
      'product',
      'operations',
      'design'
    ])
    expect(listRoles().map((role) => role.id)).toEqual(SUBAGENT_ROLE_IDS)
    expect(listRoles('core').map((role) => role.id)).toEqual(['research', 'verify', 'analyze'])
    expect(listRoles('lead').map((role) => role.id)).toEqual(['lead'])
    expect(listRoles('domain').map((role) => role.id)).toEqual([
      'engineering',
      'security',
      'finance',
      'legal',
      'product',
      'operations',
      'design'
    ])
    expect(isSubagentRole('verify')).toBe(true)
    expect(isSubagentRole('security')).toBe(true)
    expect(isSubagentRole('lead')).toBe(true)
    expect(isSubagentRole('planner')).toBe(false)
    expect(isSubagentRole(42)).toBe(false)
  })

  it('gives every role a plain-language, bounded, non-delegating prompt', () => {
    for (const role of listRoles()) {
      expect(role.systemPrompt.length).toBeGreaterThan(100)
      expect(role.systemPrompt).toContain('Never address the user directly')
      expect(role.systemPrompt).toContain('Never delegate')
      expect(role.systemPrompt).toContain('read-only')
      expect(role.systemPrompt).toContain(`Report contract: ${role.reportContract}`)
      for (const line of role.scope) expect(role.systemPrompt).toContain(line)
      expect(role.maxTurns).toBeGreaterThan(0)
      expect(role.maxTurns).toBeLessThanOrEqual(3)
      expect(role.maxTokens).toBeGreaterThan(0)
      expect(role.maxTokens).toBeLessThanOrEqual(1200)
      expect(role.toolCategories).toContain('read')
    }
  })

  it('carries the authority line: the user is the principal and no role approves anything', () => {
    for (const role of listRoles()) {
      for (const guardrail of AUTHORITY_GUARDRAILS) {
        expect(role.guardrails).toContain(guardrail)
        expect(role.systemPrompt).toContain(guardrail)
      }
      expect(role.systemPrompt).toContain('The user is the principal; you are staff.')
      expect(role.systemPrompt).toMatch(/no authority to approve/i)
      expect(role.systemPrompt).not.toMatch(/\byou are (the )?(ceo|cto|chief executive)\b/i)
    }
  })

  it('keeps the lead a planner, not a second orchestrator', () => {
    const lead = getRole('lead')
    expect(lead.tier).toBe('lead')
    for (const guardrail of LEAD_GUARDRAILS) {
      expect(lead.guardrails).toContain(guardrail)
      expect(lead.systemPrompt).toContain(guardrail)
    }
    expect(lead.systemPrompt).toContain('not a second orchestrator')
    expect(lead.systemPrompt).toContain('cannot execute or start the steps')
    // Only the lead carries the orchestrator refusal.
    for (const role of listRoles('core')) {
      expect(role.systemPrompt).not.toContain(LEAD_GUARDRAILS[0])
    }
    for (const role of listRoles('domain')) {
      expect(role.systemPrompt).not.toContain(LEAD_GUARDRAILS[0])
    }
  })

  it('gives every role the same common boundaries', () => {
    for (const role of listRoles()) {
      for (const guardrail of COMMON_GUARDRAILS) {
        expect(role.guardrails).toContain(guardrail)
      }
    }
  })

  it('states delegation as a bounded grant, not an absolute the switchboard contradicts', () => {
    for (const role of listRoles()) {
      expect(role.systemPrompt).toContain('Never delegate')
      expect(role.systemPrompt).toContain('switchboard subagent tools')
      expect(role.systemPrompt).toContain('engine and depth fences')
    }
  })

  it('falls back to research for an unknown role id', () => {
    expect(getRole('nope' as never)).toBe(SUBAGENT_ROLES.research)
  })

  it('filters workspace and shell by the parent task mode', () => {
    // Home has neither workspace nor shell.
    for (const role of SUBAGENT_ROLE_IDS) {
      const chat = resolveToolCategories(role, 'chat')
      expect(chat).not.toContain('workspace')
      expect(chat).not.toContain('shell')
      expect(chat).toContain('read')
    }
    // Work may keep them, still subject to the read-only slice and approval.
    expect(resolveToolCategories('verify', 'cowork')).toContain('shell')
    expect(resolveToolCategories('verify', 'cowork')).toContain('workspace')
    expect(resolveToolCategories('research', 'cowork')).toContain('workspace')
    expect(resolveToolCategories('research', 'cowork')).not.toContain('shell')
    expect(resolveToolCategories('lead', 'chat')).toEqual(['read', 'documents'])
  })
})

describe('markdown enterprise roles', () => {
  it('loads the zip roster as runtime definitions without replacing app staff', () => {
    const enterprise = listEnterpriseRoles()
    expect(enterprise.length).toBeGreaterThanOrEqual(54)
    expect(enterprise.map((role) => role.id)).toContain('ceo')
    expect(listRoles()).toHaveLength(11)
    expect(getRole('ceo').id).toBe('ceo')
    expect(getRole('ceo')).not.toBe(SUBAGENT_ROLES.research)
  })

  it('gives every enterprise role a bounded, read-only, non-delegating prompt', () => {
    for (const role of listEnterpriseRoles()) {
      expect(role.systemPrompt.length).toBeGreaterThan(100)
      expect(role.toolCategories).toContain('read')
      expect(role.maxTurns).toBeGreaterThan(0)
      expect(role.maxTokens).toBeGreaterThan(0)
      expect(role.systemPrompt).toContain('Never address the user directly')
      expect(role.systemPrompt).toContain('Report contract')
      for (const line of role.scope) expect(role.systemPrompt).toContain(line)
    }
  })

  it('keeps the root and workflows out of the leaf roster', () => {
    expect(getEnterpriseRoleDefinition('chief-of-staff')).toBeUndefined()
    expect(getEnterpriseRoleDefinition('finance.reconciliation')).toBeUndefined()
    expect(getEnterpriseRoleDefinition('ceo')).toBeDefined()
  })
})
