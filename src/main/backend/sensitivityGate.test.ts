import { describe, expect, it, vi } from 'vitest'
import {
  SensitivityRouter,
  assessSensitivity,
  type RouteTarget,
  type RoutingDecision
} from '../services/sensitivityRouter'
import {
  MAX_SENSITIVITY_TEXT_CHARS,
  assertSensitivityRoute,
  isLocalEndpoint,
  joinWireMessageText,
  type SensitivityDecider
} from './sensitivityGate'

/* Same S2/S3 fixtures the router's own suite classifies reliably. */
const SK_TOKEN = `sk-${'aB3_'.repeat(5)}`
const EMAIL_SAMPLE = 'ada@example.com'
const PLAIN_SAMPLE = 'Summarise the quarterly roadmap slide please'

function fakeRouter(route: RouteTarget): SensitivityDecider {
  return {
    decide: (text) => {
      const assessment = assessSensitivity(text)
      const decision: RoutingDecision = {
        route,
        tier: assessment.tier,
        categories: [...assessment.categories],
        destination: 'fake',
        explanation: 'fake decision',
        assessment
      }
      return decision
    }
  }
}

const throwingRouter: SensitivityDecider = {
  decide: () => {
    throw new Error('router down')
  }
}

describe('isLocalEndpoint', () => {
  it('admits the loopback forms a local model server uses', () => {
    for (const url of [
      'http://127.0.0.1:11434/v1',
      'http://127.0.0.1/v1',
      'http://localhost:1234/v1',
      'http://localhost/v1',
      'https://[::1]:8000/v1'
    ]) {
      expect(isLocalEndpoint(url), url).toBe(true)
    }
  })

  it('refuses cloud endpoints, an empty base URL, and look-alike hosts', () => {
    for (const url of [
      'https://api.openai.com/v1',
      'https://generativelanguage.googleapis.com/v1beta/openai',
      'http://127.0.0.1.evil.example/v1',
      'https://localhost.evil.example/v1',
      '',
      '   ',
      'not a url'
    ]) {
      expect(isLocalEndpoint(url), url).toBe(false)
    }
    expect(isLocalEndpoint(undefined)).toBe(false)
  })
})

describe('joinWireMessageText', () => {
  it('joins message contents and tool-call arguments, skipping nulls', () => {
    const text = joinWireMessageText([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'hello' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', function: { name: 'f', arguments: '{"q":1}' } }]
      },
      { role: 'tool', content: 'result', tool_call_id: 'c1' }
    ])
    expect(text).toBe('rules\nhello\n{"q":1}\nresult')
  })

  it('bounds the joined text at the cap', () => {
    const text = joinWireMessageText([{ content: 'x'.repeat(MAX_SENSITIVITY_TEXT_CHARS + 5000) }])
    expect(text).toHaveLength(MAX_SENSITIVITY_TEXT_CHARS)

    const small = joinWireMessageText([{ content: 'abcdef' }, { content: 'ghij' }], 8)
    expect(small).toHaveLength(8)
  })

  it('returns an empty string for no text', () => {
    expect(joinWireMessageText([])).toBe('')
    expect(joinWireMessageText([{ content: null }])).toBe('')
  })
})

describe('assertSensitivityRoute', () => {
  it('lets an S0 payload proceed to a cloud endpoint', () => {
    const router = new SensitivityRouter()
    const decision = assertSensitivityRoute(PLAIN_SAMPLE, { isLocal: false, router })
    expect(decision?.route).toBe('cloud')
    expect(decision?.tier).toBe('S0')
  })

  it('blocks an S3 credential payload to a cloud endpoint, fail closed', () => {
    const router = new SensitivityRouter()
    expect(() =>
      assertSensitivityRoute(`deploy key ${SK_TOKEN} now`, { isLocal: false, router })
    ).toThrow(
      'Sensitivity routing blocked this request (S3 credential): credential/financial ' +
        'material must not reach a cloud model endpoint. Use a local model, or remove the material.'
    )
    /* The block is ledgered with counts/bytes only — never the content. */
    const ledger = router.ledger()
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ tier: 'S3', route: 'block', categories: ['credential'] })
    expect(JSON.stringify(ledger)).not.toContain(SK_TOKEN)
  })

  it('blocks a local-route S2 payload to a cloud endpoint', () => {
    const router = new SensitivityRouter()
    expect(() =>
      assertSensitivityRoute(`mail ${EMAIL_SAMPLE}`, { isLocal: false, router })
    ).toThrow(/Sensitivity routing blocked this request \(S2 pii\): this data class requires a local endpoint/)
  })

  it('lets the same S2 payload proceed to a local endpoint', () => {
    const router = new SensitivityRouter()
    const decision = assertSensitivityRoute(`mail ${EMAIL_SAMPLE}`, { isLocal: true, router })
    expect(decision?.route).toBe('local')
    expect(decision?.tier).toBe('S2')
  })

  it('lets an S3 payload proceed to a local endpoint, per the routing matrix', () => {
    const router = new SensitivityRouter()
    const decision = assertSensitivityRoute(`deploy key ${SK_TOKEN} now`, {
      isLocal: true,
      router
    })
    expect(decision?.route).toBe('local')
    expect(decision?.tier).toBe('S3')
  })

  it('blocks when a router decides local for a non-local endpoint (defence in depth)', () => {
    expect(() =>
      assertSensitivityRoute(`mail ${EMAIL_SAMPLE}`, { isLocal: false, router: fakeRouter('local') })
    ).toThrow(/requires a local endpoint/)
  })

  it('lets cloud and redacted-cloud decisions proceed', () => {
    expect(
      assertSensitivityRoute(PLAIN_SAMPLE, { isLocal: false, router: fakeRouter('cloud') })?.route
    ).toBe('cloud')
    expect(
      assertSensitivityRoute(`mail ${EMAIL_SAMPLE}`, {
        isLocal: false,
        router: fakeRouter('redacted-cloud')
      })?.route
    ).toBe('redacted-cloud')
  })

  it('fails closed on S3 when the router throws, assessed by the pure classifier', () => {
    expect(() =>
      assertSensitivityRoute(`deploy key ${SK_TOKEN} now`, { isLocal: false, router: throwingRouter })
    ).toThrow(/Sensitivity routing blocked this request \(S3 credential\)/)
  })

  it('fails closed on S3 when the router could not be loaded at all', () => {
    expect(() =>
      assertSensitivityRoute(`deploy key ${SK_TOKEN} now`, { isLocal: true, router: null })
    ).toThrow(/credential\/financial material must not reach a cloud model endpoint/)
  })

  it('warns and proceeds below S3 when the router throws', () => {
    const warn = vi.fn()
    const result = assertSensitivityRoute(PLAIN_SAMPLE, { isLocal: false, router: throwingRouter, warn })
    expect(result).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('sensitivity routing unavailable')
    /* The warning carries no payload text. */
    expect(warn.mock.calls[0][0]).not.toContain(PLAIN_SAMPLE)
  })

  it('warns and proceeds below S3 when no router was loaded', () => {
    const warn = vi.fn()
    expect(assertSensitivityRoute(PLAIN_SAMPLE, { isLocal: false, router: null, warn })).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('assertSensitivityRoute — market query regression', () => {
  /* The reported request: a harmless market lookup refused with
     "Sensitivity routing blocked this request (S2 pii, internal)". The pii
     came from the phone recogniser reading a sub-agent run id, the internal
     category from a profile path in the same joined payload. */
  const BIKE_REQUEST = 'DO WEBSEARCHING FOR TODAYS SUZUKI BIKE RATE'

  it('lets the reported market request proceed to a cloud endpoint', () => {
    const router = new SensitivityRouter()
    const decision = assertSensitivityRoute(BIKE_REQUEST, { isLocal: false, router })
    expect(decision?.tier).toBe('S0')
    expect(decision?.route).toBe('cloud')
  })

  it('ignores phone-like sub-agent ids and profile paths in the joined wire text', () => {
    const text = joinWireMessageText([
      {
        content:
          'You are SelfImpulse. Profile root: C:\\Users\\HARSHEN\\AppData\\Roaming\\SelfImpulse'
      },
      { content: BIKE_REQUEST },
      {
        content:
          'Spawned sub-agent teammate_9e26476a-7283-488a-83b8-5021fc567938 ' +
          '(run sub_05b87380-5797-4455-ae81-c21f5ad0a781, depth 0).'
      }
    ])
    const router = new SensitivityRouter()
    const decision = assertSensitivityRoute(text, { isLocal: false, router })
    expect(decision?.route).toBe('cloud')
    expect(decision?.categories).not.toContain('pii')
  })

  it('still blocks a person email+phone at S2 and credential material at S3', () => {
    const router = new SensitivityRouter()
    expect(() =>
      assertSensitivityRoute('mail ada@example.com or call +1 555-123-4567', {
        isLocal: false,
        router
      })
    ).toThrow(/S2 pii/)
    expect(() =>
      assertSensitivityRoute(`deploy key ${SK_TOKEN} now`, { isLocal: false, router })
    ).toThrow(/S3 credential/)
  })
})
