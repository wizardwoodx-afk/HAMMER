import { describe, expect, it } from 'vitest'
import { parseTriggerManifest } from './manifest'
import {
  globMatches,
  resolveConnectorOperationPolicy,
  resolveManifestConnectorPolicy
} from './policy'
import { BASE_MANIFEST } from './testSupport'

const BASE = { connectorId: 'gmail', operation: 'send_email', workspaceDefault: 'ask' } as const

describe('connector operation policy', () => {
  it('falls back to the workspace default when nothing matches', () => {
    const result = resolveConnectorOperationPolicy({ ...BASE })
    expect(result).toMatchObject({ action: 'ask', source: 'workspace-default', matches: [] })
  })

  it('prefers the connector default over the workspace default', () => {
    expect(resolveConnectorOperationPolicy({ ...BASE, connectorDefault: 'allow' })).toMatchObject({
      action: 'allow',
      source: 'connector-default'
    })
  })

  it('prefers the agent connector default over the connector default', () => {
    expect(
      resolveConnectorOperationPolicy({ ...BASE, connectorDefault: 'allow', agentDefault: 'block' })
    ).toMatchObject({ action: 'block', source: 'agent-default' })
  })

  it('resolves Block over Ask over Allow regardless of rule order', () => {
    const result = resolveConnectorOperationPolicy({
      ...BASE,
      workspaceRules: [{ match: 'gmail.send_email', action: 'allow' }],
      connectorRules: [{ match: 'send*', action: 'ask' }],
      agentRules: [{ match: 'gmail.*', action: 'block' }]
    })
    expect(result.action).toBe('block')
    expect(result.source).toBe('rule')
    expect(result.matches.map((match) => match.action)).toEqual(['allow', 'ask', 'block'])
  })

  it('resolves Ask over Allow', () => {
    const result = resolveConnectorOperationPolicy({
      ...BASE,
      workspaceRules: [{ match: '*', action: 'allow' }],
      connectorRules: [{ match: 'send_email', action: 'ask' }]
    })
    expect(result.action).toBe('ask')
  })

  it('keeps Allow when it is the only matching rule', () => {
    expect(
      resolveConnectorOperationPolicy({
        ...BASE,
        connectorRules: [{ match: 'send*', action: 'allow' }]
      }).action
    ).toBe('allow')
  })

  it('matches globs case-insensitively and anchors them', () => {
    expect(globMatches('Gmail.Send*', 'gmail.send_email')).toBe(true)
    expect(globMatches('send*', 'gmail.send_email')).toBe(false)
    expect(globMatches('*', 'anything.at.all')).toBe(true)
    expect(globMatches('gmail.*.email', 'gmail.send.email')).toBe(true)
  })

  it('scopes workspace rules to the qualified path and connector rules to the operation', () => {
    const workspaceOnly = resolveConnectorOperationPolicy({
      ...BASE,
      workspaceRules: [{ match: 'send*', action: 'block' }]
    })
    expect(workspaceOnly.action).toBe('ask')
    const connectorOnly = resolveConnectorOperationPolicy({
      ...BASE,
      connectorRules: [{ match: 'send*', action: 'block' }]
    })
    expect(connectorOnly.action).toBe('block')
  })
})

describe('manifest policy integration', () => {
  const manifest = parseTriggerManifest(BASE_MANIFEST, 'company.yaml')

  it('combines connector rules, defaults and workspace rules', () => {
    expect(
      resolveManifestConnectorPolicy(manifest, {
        agentId: 'support',
        connectorId: 'gmail',
        operation: 'search'
      })
    ).toMatchObject({ action: 'allow' })
    expect(
      resolveManifestConnectorPolicy(manifest, {
        agentId: 'support',
        connectorId: 'gmail',
        operation: 'send_email'
      })
    ).toMatchObject({ action: 'ask' })
    expect(
      resolveManifestConnectorPolicy(manifest, {
        agentId: 'support',
        connectorId: 'gmail',
        operation: 'delete_all'
      })
    ).toMatchObject({ action: 'block' })
  })

  it('refuses an unknown agent or connector instead of guessing', () => {
    expect(() =>
      resolveManifestConnectorPolicy(manifest, {
        agentId: 'ghost',
        connectorId: 'gmail',
        operation: 'search'
      })
    ).toThrow(/Unknown agent/)
    expect(() =>
      resolveManifestConnectorPolicy(manifest, {
        agentId: 'support',
        connectorId: 'ghost',
        operation: 'search'
      })
    ).toThrow(/Unknown connector/)
  })
})
