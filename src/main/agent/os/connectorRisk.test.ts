import { describe, expect, it } from 'vitest'
import {
  capabilityLabel,
  connectorToolCapability,
  connectorToolFacts,
  worstCapability,
} from './connectorRisk'

describe('connectorToolCapability', () => {
  it('reads flow as read', () => {
    expect(connectorToolCapability('GMAIL_SEARCH_MESSAGES')).toBe('read')
    expect(connectorToolCapability('mcp.gmail.get_profile')).toBe('read')
    expect(connectorToolCapability('SLACK_LIST_CHANNELS')).toBe('read')
  })

  it('writes are writes', () => {
    expect(connectorToolCapability('GMAIL_SEND_EMAIL')).toBe('write')
    expect(connectorToolCapability('SLACK_SEND_MESSAGE')).toBe('write')
    expect(connectorToolCapability('GITHUB_CREATE_ISSUE')).toBe('write')
  })

  it('destructive verbs win', () => {
    expect(connectorToolCapability('GMAIL_DELETE_MESSAGE')).toBe('destructive')
    expect(connectorToolCapability('GITHUB_DELETE_REPOSITORY')).toBe('destructive')
  })

  it('unknown remote tools are treated as writes, never assumed safe', () => {
    expect(connectorToolCapability('mcp.weirdserver.zorp')).toBe('write')
  })
})

describe('worstCapability', () => {
  it('rolls an app up to its strongest tool', () => {
    expect(worstCapability(['GMAIL_SEARCH_MESSAGES'])).toBe('read')
    expect(worstCapability(['GMAIL_SEARCH_MESSAGES', 'GMAIL_SEND_EMAIL'])).toBe('write')
    expect(worstCapability(['GMAIL_SEND_EMAIL', 'GMAIL_DELETE_MESSAGE'])).toBe('destructive')
    expect(worstCapability([])).toBe('read')
  })
})

describe('labels', () => {
  it('gives plain-words chip labels', () => {
    expect(connectorToolFacts('SLACK_SEND_MESSAGE').label).toBe('Can write')
    expect(capabilityLabel('read')).toBe('Read only')
    expect(capabilityLabel('destructive')).toBe('Can delete')
  })
})
