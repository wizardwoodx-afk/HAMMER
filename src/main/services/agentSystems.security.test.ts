/**
 * Security spine wiring in the agent-systems barrel: threat-bus events reach
 * the signed runtime audit chain (redacted), the lockdown ladder escalates
 * from blocked-input events and records its transitions, and connector
 * credential refs stay inside the Credential Proxy grammar.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runtimeAudit } from '../audit/runtime'
import {
  connectorCredentialRef,
  connectorTokenVault,
  lockdownCoordinator,
  threatBus
} from './agentSystems'

afterEach(() => {
  lockdownCoordinator.forceSet('normal', 'test cleanup')
  vi.restoreAllMocks()
})

describe('security spine wiring', () => {
  it('routes threat-bus events into the signed runtime audit chain, redacted', () => {
    const record = vi.spyOn(runtimeAudit, 'record').mockResolvedValue(true)
    threatBus.publish({
      kind: 'secret-detected',
      severity: 90,
      subject: 'tool:shell',
      evidence: 'found sk-abcdefghijklmnop1234567890 in arguments'
    })

    expect(record).toHaveBeenCalledTimes(1)
    const event = record.mock.calls[0]![0] as unknown as {
      action: string
      outcome: string
      target: string
      detail: string
      metadata: { severity: number; kind: string }
    }
    expect(event.action).toBe('security.secret-detected')
    expect(event.outcome).toBe('blocked')
    expect(event.target).toBe('tool:shell')
    expect(event.metadata).toMatchObject({ severity: 90, kind: 'secret-detected' })
    expect(JSON.stringify(event)).not.toContain('sk-abcdefghijklmnop1234567890')
  })

  it('escalates the lockdown ladder from blocked-input events and records the transition', () => {
    const seen: string[] = []
    const off = threatBus.subscribe({ kinds: ['lockdown-transition'] }, (event) => seen.push(event.evidence))
    vi.spyOn(runtimeAudit, 'record').mockResolvedValue(true)
    try {
      for (let i = 0; i < 5; i += 1) {
        threatBus.publish({ kind: 'waf-block', severity: 30, subject: 'http:inbound', evidence: `blocked ${i}` })
      }
      expect(lockdownCoordinator.currentLevel).toBe('restricted')
      expect(lockdownCoordinator.effects().agentExecRequiresApproval).toBe(true)
      expect(seen.some((line) => line.includes('normal -> restricted'))).toBe(true)
    } finally {
      off()
    }
  })

  it('names connector credential refs inside the proxy grammar, deterministically', () => {
    const ref = connectorCredentialRef('My Connector!', 'account/1')
    expect(ref).toMatch(/^[a-z0-9][a-z0-9-_]{1,63}$/)
    expect(ref).toBe(connectorCredentialRef('My Connector!', 'account/1'))
    expect(ref).not.toBe(connectorCredentialRef('My Connector!', 'account/2'))

    const long = connectorCredentialRef('c'.repeat(120), 'a'.repeat(120))
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^[a-z0-9][a-z0-9-_]{1,63}$/)
  })

  it('keeps the connector token vault locked until it is unlocked', () => {
    expect(connectorTokenVault.isUnlocked).toBe(false)
  })
})
