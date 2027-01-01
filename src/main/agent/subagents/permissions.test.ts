import { describe, expect, it } from 'vitest'
import type { PermissionMode } from '@shared/types'
import { inheritPermissions, narrowPermissionMode, type ParentPermissionSnapshot } from './permissions'

const parent: ParentPermissionSnapshot = {
  permissionMode: 'auto',
  categories: ['read', 'web', 'workspace'],
  grantedTools: ['read_file', 'web_search', 'write_file'],
  approvedGrants: [
    { tool: 'web_search' },
    { tool: 'read_file', folder: 'C:/work' },
    { tool: 'write_file', folder: 'C:/work' }
  ],
  folders: ['C:/work']
}

describe('permission inheritance', () => {
  it('inherits only what the parent already holds', () => {
    const grant = inheritPermissions(parent, {
      categories: ['read', 'web', 'shell'],
      tools: ['read_file', 'web_search', 'shell_exec']
    })
    expect(grant.categories).toEqual(['read', 'web'])
    expect(grant.withheldCategories).toEqual(['shell'])
    expect(grant.grantedTools).toEqual(['read_file', 'web_search'])
    expect(grant.inheritedGrants).toEqual([
      { tool: 'web_search' },
      { tool: 'read_file', folder: 'C:/work' }
    ])
  })

  it('never widens the parent, even when the role asks for everything', () => {
    const grant = inheritPermissions(parent, {
      categories: ['read', 'web', 'tests', 'documents', 'workspace', 'shell'],
      tools: ['read_file', 'web_search', 'write_file', 'shell_exec', 'browser']
    })
    for (const category of grant.categories) expect(parent.categories).toContain(category)
    for (const tool of grant.grantedTools) expect(parent.grantedTools).toContain(tool)
    expect(grant.grantedTools).not.toContain('shell_exec')
    expect(grant.grantedTools).not.toContain('browser')
  })

  it('inherits folders only when workspace survives the parent gate', () => {
    expect(inheritPermissions(parent, { categories: ['workspace'] }).folders).toEqual(['C:/work'])
    expect(inheritPermissions(parent, { categories: ['read'] }).folders).toEqual([])
    const noWorkspace: ParentPermissionSnapshot = { ...parent, categories: ['read'] }
    expect(inheritPermissions(noWorkspace, { categories: ['workspace'] }).folders).toEqual([])
  })

  it('inherits the parent mode and only ever narrows it', () => {
    const modes: PermissionMode[] = ['plan', 'manual', 'auto', 'skip']
    for (const held of modes) {
      for (const asked of modes) {
        const result = inheritPermissions({ ...parent, permissionMode: held }, {
          categories: [],
          permissionMode: asked
        }).permissionMode
        expect(modes.indexOf(result)).toBeLessThanOrEqual(modes.indexOf(held))
        expect(modes.indexOf(result)).toBeLessThanOrEqual(modes.indexOf(asked))
      }
    }
    expect(narrowPermissionMode('auto', 'manual')).toBe('manual')
    expect(narrowPermissionMode('manual', 'skip')).toBe('manual')
    expect(narrowPermissionMode('skip')).toBe('skip')
  })

  it('inherits nothing when the parent holds nothing', () => {
    const grant = inheritPermissions(
      { permissionMode: 'plan', categories: [], grantedTools: [] },
      { categories: ['read', 'web'], tools: ['read_file'] }
    )
    expect(grant).toMatchObject({
      permissionMode: 'plan',
      categories: [],
      grantedTools: [],
      inheritedGrants: [],
      folders: [],
      withheldCategories: ['read', 'web']
    })
  })
})
