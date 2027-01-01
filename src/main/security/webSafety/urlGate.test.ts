import { describe, expect, it } from 'vitest'
import { domainToASCII } from 'node:url'
import { ManualClock } from '../clock'
import { globMatch, isGatedUrl, UrlGate, type DnsResolverPort, type UrlGateOptions, type UrlGatePolicy } from './urlGate'

const T0 = 1_000_000

/** Scripted resolver: answers per host, with a call log for pin-cache assertions. */
class ScriptedResolver implements DnsResolverPort {
  readonly calls: string[] = []
  readonly #answers = new Map<string, readonly string[]>()

  script(host: string, answers: readonly string[]): this {
    this.#answers.set(host, answers)
    return this
  }

  async lookup(host: string): Promise<readonly string[]> {
    this.calls.push(host)
    const answers = this.#answers.get(host)
    if (answers === undefined) throw new Error(`no scripted answer for ${host}`)
    return answers
  }
}

function makeGate(
  script?: (resolver: ScriptedResolver) => void,
  options: Partial<UrlGateOptions> = {}
): { gate: UrlGate; clock: ManualClock; resolver: ScriptedResolver } {
  const clock = new ManualClock(T0)
  const resolver = new ScriptedResolver()
  resolver.script('app.example.com', ['93.184.216.34', '2606:4700::1111'])
  script?.(resolver)
  const gate = new UrlGate({ clock, resolver, ...options })
  return { gate, clock, resolver }
}

interface Refusal {
  code: string | undefined
  reason: unknown
  details: Record<string, unknown>
}

function refusalOf(error: unknown): Refusal {
  const e = error as { code?: string; details?: Record<string, unknown> }
  return { code: e.code, reason: e.details?.['reason'], details: e.details ?? {} }
}

async function refusal(
  gate: UrlGate,
  url: string,
  policy?: UrlGatePolicy
): Promise<Refusal | null> {
  const verdict = await gate.inspect(url, policy)
  return verdict.allowed ? null : refusalOf(verdict.error)
}

describe('url gate: scheme, authority and port policy', () => {
  it('allows a public http(s) host and returns the normalized URL with its pins', async () => {
    const { gate } = makeGate()
    const gated = await gate.check('https://APP.example.com./login?next=%2Fhome')
    expect(gated.kind).toBe('selfimpulse.gated-url')
    expect(gated.host).toBe('app.example.com')
    expect(gated.url).toBe('https://app.example.com./login?next=%2Fhome')
    expect(gated.pinnedAddresses).toEqual(['93.184.216.34', '2606:4700::1111'])
    expect(gated.at).toBe(T0)
    expect(isGatedUrl(gated)).toBe(true)
  })

  it('refuses every non-http(s) scheme', async () => {
    const { gate } = makeGate()
    for (const url of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<b>x</b>',
      'ftp://app.example.com/file',
      'chrome://settings'
    ]) {
      const r = await refusal(gate, url)
      expect(r?.code, url).toBe('CONFINEMENT_DENIED')
      expect(r?.reason, url).toBe('scheme-denied')
    }
  })

  it('honours an explicit scheme policy and denies everything when it is empty', async () => {
    const { gate } = makeGate()
    expect(await refusal(gate, 'http://app.example.com/', { allowedSchemes: ['https'] })).toMatchObject({
      reason: 'scheme-denied'
    })
    expect(await refusal(gate, 'https://app.example.com/', { allowedSchemes: [] })).toMatchObject({
      reason: 'scheme-denied'
    })
  })

  it('refuses credentials in the URL authority', async () => {
    const { gate } = makeGate()
    const r = await refusal(gate, 'https://user:pass@app.example.com/')
    expect(r?.reason).toBe('userinfo-denied')
  })

  it('applies the port policy to the effective port', async () => {
    const { gate } = makeGate()
    // default ports pass with the default policy
    expect(await refusal(gate, 'https://app.example.com/')).toBeNull()
    expect(await refusal(gate, 'http://app.example.com/')).toBeNull()
    // a non-default port is denied unless explicitly allowed
    expect((await refusal(gate, 'https://app.example.com:8443/'))?.reason).toBe('port-denied')
    expect(await refusal(gate, 'https://app.example.com:8443/', { allowedPorts: [8443] })).toBeNull()
    // an empty port list denies even the default port
    expect((await refusal(gate, 'https://app.example.com/', { allowedPorts: [] }))?.reason).toBe('port-denied')
  })

  it('refuses unparseable, host-less and oversized targets', async () => {
    const { gate } = makeGate()
    expect((await refusal(gate, 'not a url'))?.reason).toBe('unparseable')
    expect((await refusal(gate, ''))?.reason).toBe('unparseable')
    expect((await refusal(gate, `https://app.example.com/${'a'.repeat(5000)}`))?.reason).toBe('unparseable')
    expect((await refusal(gate, 'http://./'))?.reason).toBe('host-missing')
  })
})

describe('url gate: address policy', () => {
  it('allows public IPv4 and IPv6 literals', async () => {
    const { gate } = makeGate()
    const gatedV4 = await gate.check('https://93.184.216.34/')
    expect(gatedV4.pinnedAddresses).toEqual(['93.184.216.34'])
    const gatedV6 = await gate.check('https://[2606:4700::1111]/')
    expect(gatedV6.pinnedAddresses).toEqual(['2606:4700::1111'])
  })

  it('refuses private, loopback, link-local, ULA and mapped literals', async () => {
    const { gate } = makeGate()
    for (const url of [
      'http://127.0.0.1/',
      'http://10.0.0.5/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/'
    ]) {
      const r = await refusal(gate, url)
      expect(r?.code, url).toBe('SSRF_BLOCKED')
      expect(r?.reason, url).toBe('private-target')
    }
  })

  it('refuses a hostname whose answers include any private address', async () => {
    const { gate } = makeGate((r) => {
      r.script('mixed.example.com', ['93.184.216.34', '10.0.0.5'])
      r.script('mapped.example.com', ['::ffff:169.254.169.254'])
      r.script('ula.example.com', ['fd12:3456::1'])
    })
    for (const url of ['https://mixed.example.com/', 'https://mapped.example.com/', 'https://ula.example.com/']) {
      const r = await refusal(gate, url)
      expect(r?.code, url).toBe('SSRF_BLOCKED')
      expect(r?.reason, url).toBe('private-target')
    }
  })
})

describe('url gate: DNS pinning', () => {
  it('resolves once per TTL window and re-resolves after expiry', async () => {
    const { gate, clock, resolver } = makeGate()
    await gate.check('https://app.example.com/a')
    await gate.check('https://app.example.com/b')
    expect(resolver.calls.filter((h) => h === 'app.example.com')).toHaveLength(1)
    clock.advance(60_001)
    await gate.check('https://app.example.com/c')
    expect(resolver.calls.filter((h) => h === 'app.example.com')).toHaveLength(2)
  })

  it('bounds the pin cache by capacity (LRU eviction)', async () => {
    const { gate } = makeGate(
      (r) => {
        r.script('a.example.com', ['93.223.1.1'])
        r.script('b.example.com', ['93.223.1.2'])
        r.script('c.example.com', ['93.223.1.3'])
      },
      { pinCacheCapacity: 2 }
    )
    await gate.check('https://a.example.com/')
    await gate.check('https://b.example.com/')
    expect(gate.pinCacheSize()).toBe(2)
    await gate.check('https://c.example.com/')
    expect(gate.pinCacheSize()).toBe(2)
  })

  it('refuses when the resolution differs from caller-held pins', async () => {
    const { gate } = makeGate()
    expect(await refusal(gate, 'https://app.example.com/', { pinnedAddresses: ['93.184.216.34', '2606:4700::1111'] })).toBeNull()
    const r = await refusal(gate, 'https://app.example.com/', { pinnedAddresses: ['93.184.216.34'] })
    expect(r?.reason).toBe('pin-mismatch')
    expect((await refusal(gate, 'https://app.example.com/', { pinnedAddresses: ['not-an-ip'] }))?.reason).toBe(
      'pin-mismatch'
    )
  })

  it('refuses DNS failures, empty answers, non-IP answers and answer overflow', async () => {
    const { gate } = makeGate((r) => {
      r.script('empty.example.com', [])
      r.script('garbage.example.com', ['definitely-not-an-ip'])
      r.script('flood.example.com', Array.from({ length: 65 }, (_, i) => `93.223.2.${i}`))
    })
    expect((await refusal(gate, 'https://missing.example.com/'))?.reason).toBe('dns-failed')
    expect((await refusal(gate, 'https://empty.example.com/'))?.reason).toBe('dns-empty')
    expect((await refusal(gate, 'https://garbage.example.com/'))?.reason).toBe('dns-unparseable')
    expect((await refusal(gate, 'https://flood.example.com/'))?.reason).toBe('dns-overflow')
  })
})

describe('url gate: IDN and brand identity', () => {
  it('refuses mixed-script punycode hosts', async () => {
    const host = domainToASCII('pаypal.com') // Cyrillic а inside a latin word
    expect(host.startsWith('xn--')).toBe(true)
    const { gate } = makeGate((r) => r.script(host, ['93.184.216.34']))
    const verdict = await refusal(gate, `https://${host}/`)
    expect(verdict?.code).toBe('CONFINEMENT_DENIED')
    expect(verdict?.reason).toBe('mixed-script')
  })

  it('refuses single-script confusable hosts', async () => {
    const host = domainToASCII('аор.com') // all Cyrillic; skeleton is ASCII "aop"
    const { gate } = makeGate((r) => r.script(host, ['93.184.216.34']))
    const verdict = await refusal(gate, `https://${host}/`)
    expect(verdict?.reason).toBe('confusable')
  })

  it('allows a legitimate single-script IDN host', async () => {
    const { gate } = makeGate((r) => r.script('xn--mnchen-3ya.de', ['93.184.216.34']))
    const gated = await gate.check('https://xn--mnchen-3ya.de/')
    expect(gated.host).toBe('xn--mnchen-3ya.de')
  })

  it('refuses ambiguous host labels', async () => {
    const { gate } = makeGate()
    const r = await refusal(gate, 'https://a..com/')
    expect(r?.reason).toBe('idn-invalid')
  })

  it('refuses brands outside their own domain before any DNS work', async () => {
    const { gate, resolver } = makeGate()
    expect((await refusal(gate, 'https://google.evil.com/'))?.reason).toBe('brand-impersonation')
    expect((await refusal(gate, 'https://com-accounts.evil.com/'))?.reason).toBe('brand-impersonation')
    expect(resolver.calls).toHaveLength(0)
  })
})

describe('url gate: pattern policy', () => {
  it('denies blocked globs and requires an allowlist match when one is set', async () => {
    const { gate } = makeGate()
    expect(
      (await refusal(gate, 'https://app.example.com/blocked/page', { blockedUrlPatterns: ['*app.example.com/blocked*'] }))
        ?.reason
    ).toBe('blocked-pattern')
    expect(
      (await refusal(gate, 'https://app.example.com/other', { allowedUrlPatterns: ['*app.example.com/ok*'] }))?.reason
    ).toBe('pattern-not-allowed')
    expect(
      await refusal(gate, 'https://app.example.com/ok/page', { allowedUrlPatterns: ['*app.example.com/ok*'] })
    ).toBeNull()
  })

  it('fails closed on a deny pattern it cannot evaluate', async () => {
    const { gate } = makeGate()
    const r = await refusal(gate, 'https://app.example.com/', {
      blockedUrlPatterns: [42 as unknown as string]
    })
    expect(r?.reason).toBe('blocked-pattern')
  })

  it('globMatch supports *, ?, classes and negation over bounded inputs', () => {
    expect(globMatch('*app.example.com/blocked*', 'https://app.example.com/blocked/x')).toBe(true)
    expect(globMatch('a?c', 'abc')).toBe(true)
    expect(globMatch('a[0-9]c', 'a5c')).toBe(true)
    expect(globMatch('a[!0-9]c', 'a5c')).toBe(false)
    expect(globMatch('a[!0-9]c', 'axc')).toBe(true)
    expect(globMatch('a[b', 'a[b')).toBe(true) // unclosed class is a literal
    expect(globMatch('abc', 'abcd')).toBe(false)
    expect(globMatch('a'.repeat(600), 'a')).toBe(false) // pattern cap
  })
})

describe('url gate: attestation', () => {
  it('attests a minted token and refuses plain or stale ones', async () => {
    const { gate, clock, resolver } = makeGate()
    const gated = await gate.check('https://app.example.com/login')
    const reattested = await gate.attest(gated)
    expect(reattested.host).toBe('app.example.com')
    expect(isGatedUrl(reattested)).toBe(true)

    for (const bogus of [null, undefined, {}, { kind: 'selfimpulse.gated-url' }, 'https://app.example.com/']) {
      await expect(gate.attest(bogus)).rejects.toMatchObject({
        code: 'CONFINEMENT_DENIED',
        details: { reason: 'gate-bypass' }
      })
    }

    const tampered = { ...gated, host: 'evil.example.com' }
    await expect(gate.attest(tampered)).rejects.toMatchObject({ code: 'CONFINEMENT_DENIED' })

    // Rebinding after the pin expires: the same token now re-validates against
    // a private answer and is refused as a bypass.
    clock.advance(60_001)
    resolver.script('app.example.com', ['10.0.0.5'])
    await expect(gate.attest(gated)).rejects.toMatchObject({
      code: 'CONFINEMENT_DENIED',
      details: { reason: 'gate-bypass', underlying: 'private-target' }
    })
  })
})
