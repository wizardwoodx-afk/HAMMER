import { describe, expect, it } from 'vitest'
import { resolveRunRole } from './runner'

describe('resolveRunRole', () => {
  it('keeps a staff handoff as itself', () => {
    const resolved = resolveRunRole({ role: 'verify' })
    expect(resolved.handoffRole).toBe('verify')
    expect(resolved.markdownRole).toBeUndefined()
    expect(resolved.roleDefinition.id).toBe('verify')
  })

  it('files a markdown enterprise role under research but runs the spec', () => {
    const resolved = resolveRunRole({ role: 'research', markdownRole: 'ceo' })
    expect(resolved.handoffRole).toBe('research')
    expect(resolved.markdownRole).toBe('ceo')
    expect(resolved.roleDefinition.id).toBe('ceo')
    expect(resolved.roleDefinition.label).toBe('Chief Executive Agent')
  })

  it('accepts an enterprise id in the role slot as well', () => {
    const resolved = resolveRunRole({ role: 'ceo' as never })
    expect(resolved.handoffRole).toBe('research')
    expect(resolved.markdownRole).toBe('ceo')
    expect(resolved.roleDefinition.toolCategories).toContain('read')
  })

  it('refuses an unknown markdown role instead of silently falling back', () => {
    expect(() => resolveRunRole({ role: 'research', markdownRole: 'not-a-role' })).toThrow(
      /Unknown markdown agent role/
    )
  })
})