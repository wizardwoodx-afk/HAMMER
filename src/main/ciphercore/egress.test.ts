import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, EgressAuthority, evaluateHost, matchHostPattern, normalizeHost } from './egress'
import { isSelfImpulseError } from '@shared/sovereign'

const resolver = async (host: string): Promise<string[]> => {
  if (host === 'api.anthropic.com') return ['104.18.0.1']
  if (host === 'internal.local') return ['10.0.0.7']
  if (host === 'mapped.example') return ['::ffff:10.0.0.7']
  throw new Error('NXDOMAIN')
}

function authority(overrides?: ConstructorParameters<typeof EgressAuthority>[0]): EgressAuthority {
  return new EgressAuthority({ resolve: resolver, ...overrides })
}

async function catches(promise: Promise<unknown>, code: string): Promise<boolean> {
  try {
    await promise
    return false
  } catch (err) {
    return isSelfImpulseError(err) && err.code === code
  }
}

describe('normalizeHost', () => {
  it('lowercases, strips the trailing dot and keeps IP literals', () => {
    expect(normalizeHost('API.Anthropic.COM.')).toBe('api.anthropic.com')
    expect(normalizeHost('10.0.0.1')).toBe('10.0.0.1')
  })

  it('punycodes IDN hosts', () => {
    expect(normalizeHost('bücher.example')).toBe('xn--bcher-kva.example')
  })

  it('rejects empty input', () => {
    expect(() => normalizeHost('')).toThrow()
  })
})

describe('matchHostPattern', () => {
  it('matches exact hosts and the catch-all', () => {
    expect(matchHostPattern('api.x.ai', 'api.x.ai', [])).toBe(true)
    expect(matchHostPattern('api.x.ai', 'evil.x.ai', [])).toBe(false)
    expect(matchHostPattern('*', 'anything.example', [])).toBe(true)
  })

  it('wildcard matches subdomains but not the apex', () => {
    expect(matchHostPattern('*.github.com', 'api.github.com', [])).toBe(true)
    expect(matchHostPattern('*.github.com', 'github.com', [])).toBe(false)
  })

  it('matches CIDR patterns against resolved addresses', () => {
    expect(matchHostPattern('10.0.0.0/8', 'internal.local', ['10.0.0.7'])).toBe(true)
    expect(matchHostPattern('10.0.0.0/8', 'internal.local', ['11.0.0.7'])).toBe(false)
    expect(matchHostPattern('2001:db8::/32', 'v6.example', ['2001:db8:1::1'])).toBe(true)
  })
})

describe('EgressAuthority default deny', () => {
  it('denies a surface with no matching rule', async () => {
    const decision = await authority().decide('integration', 'https://api.anthropic.com/v1')
    expect(decision.effect).toBe('deny')
    expect(decision.rule).toBe('default-deny')
  })

  it('assertAllowed throws EGRESS_BLOCKED on deny', async () => {
    const egress = authority()
    expect(await catches(egress.assertAllowed('telemetry', 'https://api.anthropic.com/'), 'EGRESS_BLOCKED')).toBe(true)
  })

  it('allows a host covered by a rule and emits the decision', async () => {
    const seen: string[] = []
    const egress = authority({ onDecision: (d) => seen.push(`${d.surface}:${d.host}:${d.effect}`) })
    const decision = await egress.assertAllowed('model-api', 'https://api.anthropic.com/v1/messages')
    expect(decision.effect).toBe('allow')
    expect(decision.addresses).toEqual(['104.18.0.1'])
    expect(seen).toEqual(['model-api:api.anthropic.com:allow'])
  })

  it('first match wins: a deny ahead of an allow blocks', async () => {
    const egress = authority({
      rules: [
        { surface: 'model-api', host: 'api.anthropic.com', effect: 'deny' },
        { surface: 'model-api', host: 'api.anthropic.com', effect: 'allow' }
      ]
    })
    const decision = await egress.decide('model-api', 'https://api.anthropic.com/')
    expect(decision.effect).toBe('deny')
    expect(decision.rule).toBe(0)
  })

  it('honors temporary grants until they expire', async () => {
    let now = new Date('2026-01-01T00:00:00Z')
    const egress = authority({ now: () => now })
    expect(await catches(egress.assertAllowed('integration', 'https://internal.local/'), 'EGRESS_BLOCKED')).toBe(true)
    const grant = egress.grantTemporary({ surface: 'integration', host: 'internal.local' }, 60_000)
    expect(grant.expiresAt).toBe('2026-01-01T00:01:00.000Z')
    const allowed = await egress.assertAllowed('integration', 'https://internal.local/')
    expect(allowed.effect).toBe('allow')
    // The positive decision is cached for five minutes, so expiry is
    // observed by a fresh authority loading the same (now stale) rules.
    now = new Date('2026-01-01T00:02:00Z')
    const later = authority({ now: () => now, rules: egress.rules() })
    const expired = await later.decide('integration', 'https://internal.local/')
    expect(expired.effect).toBe('deny')
  })

  it('refuses DNS failures as EGRESS_BLOCKED', async () => {
    const egress = authority()
    expect(await catches(egress.assertAllowed('model-api', 'https://nxdomain.example/'), 'EGRESS_BLOCKED')).toBe(true)
  })

  it('rejects break-glass grants outside the allowed window', () => {
    const egress = authority()
    expect(() => egress.grantTemporary({ surface: 'browser', host: 'x.example' }, 1000)).toThrow()
    expect(() => egress.grantTemporary({ surface: 'browser', host: 'x.example' }, 24 * 60 * 60 * 1000 + 1)).toThrow()
  })

  it('does not let a wildcard allow rule reach a private destination', async () => {
    /* The documented floor: private ranges need a rule that NAMES them. A
     * catch-all allow is not that, or a poisoned DNS answer would ride it
     * into loopback/RFC1918/metadata. */
    const wildcard = authority({
      rules: [{ surface: 'integration', host: '*', effect: 'allow' }]
    })
    const decision = await wildcard.decide('integration', 'https://internal.local/')
    expect(decision.effect).toBe('deny')
    expect(decision.reason).toContain('private address')

    // Public destinations still pass under the same wildcard.
    const publicDecision = await wildcard.decide('integration', 'https://api.anthropic.com/')
    expect(publicDecision.effect).toBe('allow')

    // A rule that names the host, the address, or a covering CIDR is explicit.
    const named = authority({ rules: [{ surface: 'integration', host: 'internal.local', effect: 'allow' }] })
    expect((await named.decide('integration', 'https://internal.local/')).effect).toBe('allow')
    const cidr = authority({ rules: [{ surface: 'integration', host: '10.0.0.0/8', effect: 'allow' }] })
    expect((await cidr.decide('integration', 'https://internal.local/')).effect).toBe('allow')
    const literal = authority({ rules: [{ surface: 'integration', host: '10.0.0.7', effect: 'allow' }] })
    expect((await literal.decide('integration', 'https://10.0.0.7/')).effect).toBe('allow')
  })

  it('validates rule shape on setRules', () => {
    const egress = authority()
    expect(() => egress.setRules([{ surface: 'bogus' as never, host: 'x', effect: 'allow' }])).toThrow()
    expect(() => egress.setRules([{ surface: 'browser', host: '', effect: 'allow' }])).toThrow()
    expect(() => egress.setRules([{ surface: 'browser', host: 'x', effect: 'maybe' as never }])).toThrow()
  })
})

describe('evaluateHost', () => {
  it('answers without DNS and reports default deny', () => {
    expect(evaluateHost(DEFAULT_RULES, 'model-api', 'api.openai.com').effect).toBe('allow')
    expect(evaluateHost(DEFAULT_RULES, 'browser', 'example.com').effect).toBe('deny')
    expect(evaluateHost(DEFAULT_RULES, 'mcp-remote', 'example.com').effect).toBe('deny')
  })
})
