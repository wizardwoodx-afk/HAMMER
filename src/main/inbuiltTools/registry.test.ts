import { describe, expect, it } from 'vitest'
import { CAPABILITY_GROUPS } from '../agent/tools/toolCatalog'
import { INBUILT_TOOL_GROUPS, inbuiltGroup, inbuiltGroupNames } from '.'

describe('built-in tool registry', () => {
  it('covers exactly the groups the agent can activate', () => {
    expect(INBUILT_TOOL_GROUPS.map((group) => group.id).sort()).toEqual(
      (Object.keys(CAPABILITY_GROUPS) as string[]).sort()
    )
  })

  it('never exposes a tool group as a user preference', () => {
    for (const group of INBUILT_TOOL_GROUPS) {
      expect(group.userVisible).toBe(false)
    }
  })

  it('has a name and a summary for every group', () => {
    for (const group of INBUILT_TOOL_GROUPS) {
      expect(group.name.length).toBeGreaterThan(0)
      expect(group.summary.length).toBeGreaterThan(0)
      expect(inbuiltGroup(group.id)).toBe(group)
    }
  })

  it('lists every non-core group for the capability description', () => {
    const names = inbuiltGroupNames(true)
    expect(names).toHaveLength(INBUILT_TOOL_GROUPS.length - 1)
    expect(names).not.toContain('Core workspace')
  })

  it('returns nothing for an id that was never declared', () => {
    expect(inbuiltGroup('not-a-real-group')).toBeUndefined()
  })
})
