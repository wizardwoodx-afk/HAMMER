import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  parseFrontmatter,
  parseMarkdownAgent,
  MarkdownSpecError
} from './parse'
import {
  getMarkdownAgentSpec,
  isMarkdownAgentId,
  listMarkdownRoleSummaries,
  loadMarkdownAgentRoster,
  reloadMarkdownAgentRoster
} from './loader'
import { getEnterpriseRoleDefinition, getRole, resolveToolCategories } from '../subagents/roles'

const snapshot = JSON.parse(
  readFileSync(new URL('./roster.generated.json', import.meta.url), 'utf8')
) as {
  roles: Array<{
    roleId: string
    title: string
    mission: string
    tools: string[]
    successCriteria: string[]
  }>
  workflows: Array<{ templateId: string }>
}

describe('markdown agent specs', () => {
  it('parses block lists, inline lists, and quoted scalars', () => {
    const data = parseFrontmatter(
      `---
id: sample
title: "Sample Agent"
tools: [read, write]
mission: A mission with: a colon.
items:
  - one
  - two
---`,
      'sample.md'
    )
    expect(data.id).toBe('sample')
    expect(data.title).toBe('Sample Agent')
    expect(data.tools).toEqual(['read', 'write'])
    expect(data.mission).toBe('A mission with: a colon.')
    expect(data.items).toEqual(['one', 'two'])
  })

  it('rejects a role with no tools or no success criteria', () => {
    expect(() =>
      parseMarkdownAgent(
        '---\nid: x\ntitle: X\nmission: M\nkind: role\ntools: []\n---',
        'x.md'
      )
    ).toThrow(MarkdownSpecError)
    expect(() =>
      parseMarkdownAgent(
        '---\nid: x\ntitle: X\nmission: M\nkind: role\ntools: [read]\n---',
        'x.md'
      )
    ).toThrow(/success criterion/)
  })

  it('loads 54 roles, one root, and five workflows from markdown', () => {
    const roster = loadMarkdownAgentRoster()
    expect(roster.roles.length).toBeGreaterThanOrEqual(54)
    expect(roster.root?.id).toBe('chief-of-staff')
    expect(roster.workflows).toHaveLength(5)
    expect(roster.byId.size).toBeGreaterThanOrEqual(60)
  })

  it('keeps the generated zip snapshot present in the markdown roster', () => {
    const roster = loadMarkdownAgentRoster()
    expect(snapshot.roles.length).toBeGreaterThanOrEqual(54)
    expect(snapshot.workflows.length).toBe(5)
    expect(snapshot.workflows.map((workflow) => workflow.templateId).sort()).toEqual(
      [...roster.workflows.map((workflow) => workflow.id)].sort()
    )
    for (const entry of snapshot.roles) {
      const spec = roster.byId.get(entry.roleId)
      expect(spec, `missing ${entry.roleId}`).toBeDefined()
      expect(spec!.title).toBe(entry.title)
      expect(spec!.mission).toBe(entry.mission)
      expect(spec!.tools).toEqual(entry.tools)
      expect(spec!.successCriteria).toEqual(entry.successCriteria)
    }
  })

  it('builds a governed runtime definition for an enterprise role', () => {
    const definition = getEnterpriseRoleDefinition('ceo')!
    expect(definition.id).toBe('ceo')
    expect(definition.label).toBe('Chief Executive Agent')
    expect(definition.toolCategories).toContain('read')
    expect(definition.toolCategories).toContain('workspace')
    expect(definition.systemPrompt).toContain('Own the company objective')
    expect(definition.systemPrompt).toContain('no authority to approve')
    expect(definition.guardrails.length).toBeGreaterThan(3)
  })

  it('resolves enterprise ids through getRole and keeps the unknown fallback', () => {
    expect(getRole('ceo').id).toBe('ceo')
    expect(getRole('ceo')).not.toBe(getRole('research'))
    expect(getRole('not-a-role')).toBe(getRole('research'))
    expect(resolveToolCategories('ceo', 'cowork')).toContain('read')
    expect(resolveToolCategories('ceo', 'cowork')).toContain('workspace')
  })

  it('distinguishes roles, the root, and workflows', () => {
    expect(isMarkdownAgentId('ceo')).toBe(true)
    expect(isMarkdownAgentId('chief-of-staff')).toBe(false)
    expect(isMarkdownAgentId('finance.reconciliation')).toBe(false)
    expect(getMarkdownAgentSpec('ceo')?.kind).toBe('role')
  })

  it('lists summaries without leaking workflow documents', () => {
    const summaries = listMarkdownRoleSummaries()
    expect(summaries).toHaveLength(55)
    expect(summaries.some((role) => role.id === 'chief-of-staff')).toBe(true)
    expect(summaries.some((role) => role.id === 'finance.reconciliation')).toBe(false)
  })

  it('reloads after the cache is cleared', () => {
    const first = loadMarkdownAgentRoster()
    const second = reloadMarkdownAgentRoster()
    expect(second.roles).toHaveLength(first.roles.length)
    expect(second.byId.get('ceo')?.title).toBe('Chief Executive Agent')
  })
})