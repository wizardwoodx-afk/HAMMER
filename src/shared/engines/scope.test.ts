/**
 * Scope model contract: the group defaults the owner set (shared for
 * presentation, separate for policy and integrations, never-share for the
 * data boundary), the typed refusal when code asks to share a boundary
 * group, and the resolution rule (shared wins only when a value exists).
 */
import { describe, expect, it } from 'vitest'
import {
  NeverShareScopeError,
  SCOPE_GROUPS,
  canShare,
  defaultScopeChoice,
  effectiveScope,
  isScopeChoice,
  isScopeGroupId,
  resolveScoped,
  scopeFor,
  scopeGroup
} from './scope'

describe('scope model', () => {
  it('declares every group once with a label and a description', () => {
    const ids = SCOPE_GROUPS.map((group) => group.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const group of SCOPE_GROUPS) {
      expect(group.label.length).toBeGreaterThan(0)
      expect(group.description.length).toBeGreaterThan(0)
    }
  })

  it('shares presentation and model groups by default', () => {
    for (const group of ['brain', 'personality', 'chatColor', 'general'] as const) {
      expect(scopeFor(group)).toBe('shared')
      expect(canShare(group)).toBe(true)
    }
  })

  it('keeps policy, identity and integration groups separate by default', () => {
    for (const group of ['identity', 'approvals', 'connections', 'skills', 'voice', 'limits', 'privacy'] as const) {
      expect(scopeFor(group)).toBe('separate')
      expect(canShare(group)).toBe(true)
    }
  })

  it('locks the data boundary: workspace, memory, credentials and activity', () => {
    for (const group of ['workspace', 'memory', 'credentials', 'logging'] as const) {
      expect(scopeFor(group)).toBe('never_share')
      expect(canShare(group)).toBe(false)
      expect(scopeGroup(group).lockedReason).toBeTruthy()
    }
  })

  it('carries a warning on the approvals group', () => {
    expect(scopeGroup('approvals').shareWarning).toBeTruthy()
  })

  it('rejects unknown groups instead of guessing', () => {
    expect(() => scopeGroup('nope' as never)).toThrow(/Unknown settings scope group/)
    expect(isScopeGroupId('brain')).toBe(true)
    expect(isScopeGroupId('nope')).toBe(false)
  })
})

describe('scope choices', () => {
  it('defaults a shared group to shared and the rest to personal', () => {
    expect(defaultScopeChoice('brain')).toBe('shared')
    expect(defaultScopeChoice('voice')).toBe('personal')
    expect(defaultScopeChoice('workspace')).toBe('personal')
  })

  it('never reads a never-share group back as shared', () => {
    expect(effectiveScope('memory', 'shared')).toBe('personal')
    expect(effectiveScope('memory', 'work')).toBe('work')
    expect(effectiveScope('brain', 'nonsense' as never)).toBe('shared')
    expect(isScopeChoice('shared')).toBe(true)
    expect(isScopeChoice('both')).toBe(false)
  })
})

describe('resolveScoped', () => {
  const values = { personal: 'personal-value', work: 'work-value' }

  it('gives both engines the shared value when one exists', () => {
    const scoped = { ...values, scope: 'shared' as const, shared: 'one-value' }
    expect(resolveScoped('brain', 'personal', scoped)).toBe('one-value')
    expect(resolveScoped('brain', 'work', scoped)).toBe('one-value')
  })

  it('falls back to the engine’s own value until a shared value is saved', () => {
    const scoped = { ...values, scope: 'shared' as const }
    expect(resolveScoped('brain', 'personal', scoped)).toBe('personal-value')
    expect(resolveScoped('brain', 'work', scoped)).toBe('work-value')
  })

  it('never copies a personal or work value into the other engine', () => {
    expect(resolveScoped('voice', 'work', { ...values, scope: 'personal', shared: undefined })).toBe(
      'work-value'
    )
    expect(resolveScoped('voice', 'personal', { ...values, scope: 'work' })).toBe('personal-value')
  })

  it('resolves a never-share group per engine', () => {
    expect(resolveScoped('workspace', 'personal', { ...values, scope: 'personal' })).toBe(
      'personal-value'
    )
    expect(resolveScoped('workspace', 'work', { ...values, scope: 'work' })).toBe('work-value')
  })

  it('throws a typed refusal when asked to share a never-share group', () => {
    expect(() =>
      resolveScoped('memory', 'work', { ...values, scope: 'shared', shared: 'leak' })
    ).toThrow(NeverShareScopeError)
    try {
      resolveScoped('credentials', 'personal', { ...values, shared: 'secret' })
    } catch (error) {
      expect(error).toBeInstanceOf(NeverShareScopeError)
      expect((error as NeverShareScopeError).code).toBe('never_share_scope')
      expect((error as NeverShareScopeError).group).toBe('credentials')
    }
  })
})
