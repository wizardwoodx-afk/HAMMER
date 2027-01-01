import { describe, expect, it } from 'vitest'
import {
  SensitivityRouter,
  SensitivityRouterError,
  assessSensitivity,
  routeRequest,
  type SensitivityTier
} from './sensitivityRouter'

const SK_TOKEN = `sk-${'aB3_'.repeat(5)}`
const CARD_VALID = '4111 1111 1111 1111'
const CARD_INVALID = '4111 1111 1111 1112'
const IBAN_SAMPLE = 'GB29NWBK60161331926819'
const SSN_SAMPLE = '123-45-6789'
const EMAIL_SAMPLE = 'ada@example.com'

describe('assessSensitivity — tiers', () => {
  it('returns S0 with no findings for empty or plain text', () => {
    expect(assessSensitivity('')).toEqual({
      tier: 'S0',
      categories: [],
      findings: [],
      reasons: []
    })
    expect(assessSensitivity('   \n\t ')).toEqual({
      tier: 'S0',
      categories: [],
      findings: [],
      reasons: []
    })
    const plain = assessSensitivity('Summarise the quarterly roadmap slide please')
    expect(plain.tier).toBe('S0')
    expect(plain.findings).toEqual([])
  })

  it('detects each credential pattern as S3 credential material', () => {
    const samples = [
      `deploy key ${SK_TOKEN} now`,
      'AWS key AKIAIOSFODNN7EXAMPLE in the log',
      `token ghp_${'Ab1'.repeat(8)} leaked`,
      'chat token xoxb-1234567890abcdef here',
      '{"apiKey":"abcdefgh12345678"}',
      'password = supersecret99',
      'Authorization: Bearer abcdefghijklmnop123456',
      '-----BEGIN RSA PRIVATE KEY-----'
    ]
    for (const sample of samples) {
      const assessment = assessSensitivity(sample)
      expect(assessment.tier, sample).toBe('S3')
      expect(assessment.categories).toContain('credential')
    }
  })

  it('counts repeated credential hits', () => {
    const assessment = assessSensitivity(`${SK_TOKEN} and ${SK_TOKEN}`)
    expect(assessment.findings).toEqual([{ category: 'credential', count: 2 }])
    expect(assessment.reasons).toContain(
      'Found 2 credential pattern(s) — regulated secret material'
    )
  })

  it('detects a Luhn-valid payment card as S3 financial', () => {
    const assessment = assessSensitivity(`card ${CARD_VALID} on file`)
    expect(assessment.tier).toBe('S3')
    expect(assessment.categories).toEqual(['financial'])
    expect(assessment.findings).toEqual([{ category: 'financial', count: 1 }])
  })

  it('does not treat a Luhn-invalid long number as a card', () => {
    const assessment = assessSensitivity(`reference ${CARD_INVALID} quoted`)
    expect(assessment.tier).not.toBe('S3')
    expect(assessment.categories).not.toContain('financial')
  })

  it('detects bank identifiers and government identifiers as S3 financial', () => {
    const iban = assessSensitivity(`IBAN ${IBAN_SAMPLE}`)
    expect(iban.tier).toBe('S3')
    expect(iban.categories).toEqual(['financial'])

    const ssn = assessSensitivity(`id ${SSN_SAMPLE} on record`)
    expect(ssn.tier).toBe('S3')
    expect(ssn.categories).toEqual(['financial'])
    expect(ssn.findings).toEqual([{ category: 'financial', count: 1 }])
  })

  it('rates health keywords S2 alone and S3 with an identifier marker', () => {
    const keywordOnly = assessSensitivity(
      'The patient asked about blood pressure guidance'
    )
    expect(keywordOnly.tier).toBe('S2')
    expect(keywordOnly.categories).toContain('health')

    const withIdentifier = assessSensitivity(
      'Patient MRN 8841 — diagnosis and prescription noted'
    )
    expect(withIdentifier.tier).toBe('S3')
    expect(withIdentifier.categories).toContain('health')

    const dobVersion = assessSensitivity('treating physician noted DOB on the chart')
    expect(dobVersion.tier).toBe('S3')
  })

  it('detects email, phone, and postal addresses as S2 pii with counts', () => {
    const email = assessSensitivity(`mail ${EMAIL_SAMPLE} or ben@example.org`)
    expect(email.tier).toBe('S2')
    expect(email.categories).toEqual(['pii'])
    expect(email.findings).toEqual([{ category: 'pii', count: 2 }])
    expect(email.reasons).toContain('Found 2 email address(es) — personal data')

    const phone = assessSensitivity('Call +1 555-123-4567 tomorrow')
    expect(phone.tier).toBe('S2')
    expect(phone.categories).toContain('pii')
    expect(phone.findings).toEqual([{ category: 'pii', count: 1 }])

    const postal = assessSensitivity('Meet at 123 Main Street tomorrow')
    expect(postal.tier).toBe('S2')
    expect(postal.categories).toContain('pii')
    expect(postal.findings).toEqual([{ category: 'pii', count: 1 }])
  })

  it('does not read dates and timestamps as phone numbers', () => {
    for (const text of [
      'Screenshot 2026-12-17 113623.png',
      'backup 2026-12-17 11:36:23.log',
      'run at 17/12/2026 11:36'
    ]) {
      const result = assessSensitivity(text)
      expect(result.tier).toBe('S0')
      expect(result.categories).not.toContain('pii')
    }
  })

  it('detects internal hostnames and paths as S1 internal', () => {
    const host = assessSensitivity('see build-node.internal for logs')
    expect(host.tier).toBe('S1')
    expect(host.categories).toEqual(['internal'])

    const homePath = assessSensitivity('notes live in /home/ada/notes/today.txt')
    expect(homePath.tier).toBe('S1')
    expect(homePath.categories).toEqual(['internal'])

    const windowsPath = assessSensitivity('open C:\\Users\\ada\\notes\\today.txt')
    expect(windowsPath.tier).toBe('S1')

    const uncPath = assessSensitivity('mirror \\\\fileserver\\share\\notes\\today.txt')
    expect(uncPath.tier).toBe('S1')
  })

  it('rates confidential/trade-secret markers S2 and internal-use markers S1', () => {
    const confidential = assessSensitivity('This pricing sheet is CONFIDENTIAL')
    expect(confidential.tier).toBe('S2')
    expect(confidential.categories).toEqual(['internal'])

    const tradeSecret = assessSensitivity('the formula is a trade secret')
    expect(tradeSecret.tier).toBe('S2')
    expect(tradeSecret.categories).toEqual(['internal'])

    const internalUse = assessSensitivity('marked internal use only — do not share')
    expect(internalUse.tier).toBe('S1')
    expect(internalUse.categories).toEqual(['internal'])
  })

  it('takes the maximum tier across detectors', () => {
    const assessment = assessSensitivity(
      `internal host build-node.internal, mail ${EMAIL_SAMPLE}, key ${SK_TOKEN}`
    )
    expect(assessment.tier).toBe('S3')
    expect(assessment.categories).toEqual(['credential', 'pii', 'internal'])
  })

  it('findings carry only category and count — never matched raw text', () => {
    const assessment = assessSensitivity(
      `keys ${SK_TOKEN}, card ${CARD_VALID}, mail ${EMAIL_SAMPLE}`
    )
    for (const finding of assessment.findings) {
      expect(Object.keys(finding).sort()).toEqual(['category', 'count'])
    }
    const serialised = JSON.stringify(assessment)
    expect(serialised).not.toContain(SK_TOKEN)
    expect(serialised).not.toContain(CARD_VALID)
    expect(serialised).not.toContain(EMAIL_SAMPLE)
  })
})

describe('assessSensitivity — market queries and phone precision', () => {
  /* Regression: "DO WEBSEARCHING FOR TODAYS SUZUKI BIKE RATE" was blocked as
     S2 pii (the joined request carried a sub-agent run id the phone
     recogniser read as a phone number, plus an internal profile path). A
     brand + price/rate query is market data, never personal data. */
  const MARKET_QUERIES = [
    'DO WEBSEARCHING FOR TODAYS SUZUKI BIKE RATE',
    'Suzuki bike rate',
    "today's price of the Suzuki motorcycle",
    'WHAT IS THE SUZUKI BIKE RATE TODAY'
  ]

  it('does not treat a brand + price/rate query as personal data', () => {
    for (const query of MARKET_QUERIES) {
      const assessment = assessSensitivity(query)
      expect(assessment.tier, query).toBe('S0')
      expect(assessment.categories, query).not.toContain('pii')
    }
  })

  it('does not read sub-agent or run ids as phone numbers', () => {
    for (const text of [
      'sub_05b87380-5797-4455-ae81-c21f5ad0a781',
      'Spawned sub-agent teammate_9e26476a-7283-488a-83b8-5021fc567938 ' +
        '(run sub_05b87380-5797-4455-ae81-c21f5ad0a781, depth 0).',
      'msg_547783b4-9b93-4b6a-a6a7-3ee3b5125051'
    ]) {
      expect(assessSensitivity(text).categories, text).not.toContain('pii')
    }
  })

  it('does not read IPv4 addresses as phone numbers', () => {
    for (const text of ['169.254.169.254', 'http://192.168.10.25:8080/v1']) {
      const assessment = assessSensitivity(text)
      expect(assessment.categories, text).not.toContain('pii')
    }
  })

  it('does not read thousands grouping as a phone number', () => {
    expect(assessSensitivity('population 12 345 678 901').categories).not.toContain('pii')
    expect(assessSensitivity('budget 1 048 576 000').categories).not.toContain('pii')
  })

  it('still detects real phone numbers in their common formats', () => {
    for (const text of [
      'Call +1 555-123-4567 tomorrow',
      'call +91 98765 43210',
      'ring (555) 123-4567',
      'tel 555-123-4567',
      'mobile 555 123 4567'
    ]) {
      const assessment = assessSensitivity(text)
      expect(assessment.tier, text).toBe('S2')
      expect(assessment.categories, text).toContain('pii')
    }
  })

  it('keeps a person email+phone S2 and credentials/financial material S3', () => {
    const person = assessSensitivity(`reach ${EMAIL_SAMPLE} or +1 555-123-4567`)
    expect(person.tier).toBe('S2')
    expect(person.categories).toContain('pii')
    /* A government id stays blocked (S2 pii today, never S0/S1). */
    expect(['S2', 'S3']).toContain(assessSensitivity('Aadhaar 1234 5678 9012').tier)
    expect(assessSensitivity(`card ${CARD_VALID}`).tier).toBe('S3')
    expect(assessSensitivity('password = supersecret99').tier).toBe('S3')
  })
})

describe('routeRequest — routing matrix', () => {
  it('keeps S3 on the local model when available', () => {
    const decision = routeRequest(`key ${SK_TOKEN}`, {
      localAvailable: true,
      cloudAvailable: true
    })
    expect(decision.route).toBe('local')
    expect(decision.tier).toBe('S3')
    expect(decision.destination).toBe('local-model')
    expect(decision.explanation).toContain('nothing was sent to the cloud')
    expect(decision.explanation).not.toContain(SK_TOKEN)
  })

  it('fails closed for S3 when no local model is available — never cloud', () => {
    const decision = routeRequest(`key ${SK_TOKEN}`, {
      localAvailable: false,
      cloudAvailable: true
    })
    expect(decision.route).toBe('block')
    expect(decision.destination).toBe('blocked')
    expect(decision.explanation).toContain('NOT sent anywhere')
    expect(decision.explanation).toContain('local model is unavailable')
  })

  it('never sends S3 to redacted-cloud even when redaction is enabled', () => {
    const policy = { redactSensitiveForCloud: true }
    expect(
      routeRequest(`key ${SK_TOKEN}`, {
        policy,
        localAvailable: true,
        cloudAvailable: true
      }).route
    ).toBe('local')
    expect(
      routeRequest(`key ${SK_TOKEN}`, {
        policy,
        localAvailable: false,
        cloudAvailable: true
      }).route
    ).toBe('block')
  })

  it('keeps S2 local by default and blocks when no local model exists', () => {
    const text = `mail ${EMAIL_SAMPLE}`
    const local = routeRequest(text, { localAvailable: true, cloudAvailable: true })
    expect(local.route).toBe('local')
    expect(local.destination).toBe('local-model')
    expect(local.explanation).toBe(
      'S2 sensitive content (pii) detected — kept on the local model ' +
        '(local-model); nothing was sent to the cloud.'
    )

    const blocked = routeRequest(text, { localAvailable: false, cloudAvailable: true })
    expect(blocked.route).toBe('block')
    expect(blocked.explanation).toContain('NOT sent anywhere')
  })

  it('routes S2 to redacted-cloud only when redaction is enabled and cloud is available', () => {
    const text = `mail ${EMAIL_SAMPLE}`
    const redacted = routeRequest(text, {
      policy: { redactSensitiveForCloud: true },
      localAvailable: true,
      cloudAvailable: true
    })
    expect(redacted.route).toBe('redacted-cloud')
    expect(redacted.destination).toBe('cloud-model')
    expect(redacted.explanation).toContain('only after redaction of pii')
    expect(redacted.explanation).toContain('caller performs the redaction')
    expect(redacted.explanation).not.toContain(EMAIL_SAMPLE)

    const noCloud = routeRequest(text, {
      policy: { redactSensitiveForCloud: true },
      localAvailable: true,
      cloudAvailable: false
    })
    expect(noCloud.route).toBe('local')

    const neither = routeRequest(text, {
      policy: { redactSensitiveForCloud: true },
      localAvailable: false,
      cloudAvailable: false
    })
    expect(neither.route).toBe('block')
  })

  it('sends hard S1 work to the cloud and keeps simple/local S1 work local', () => {
    const text = 'see build-node.internal for logs'
    const hard = routeRequest(text, {
      localAvailable: true,
      cloudAvailable: true,
      complexity: 'hard'
    })
    expect(hard.route).toBe('cloud')
    expect(hard.destination).toBe('cloud-model')
    expect(hard.explanation).toContain('sensitivity allows cloud routing')

    const simple = routeRequest(text, {
      localAvailable: true,
      cloudAvailable: true,
      complexity: 'simple'
    })
    expect(simple.route).toBe('local')

    const noLocal = routeRequest(text, {
      localAvailable: false,
      cloudAvailable: true,
      complexity: 'simple'
    })
    expect(noLocal.route).toBe('cloud')

    const neither = routeRequest(text, {
      localAvailable: false,
      cloudAvailable: false,
      complexity: 'hard'
    })
    expect(neither.route).toBe('block')
  })

  it('honours allowCloudAtTier below S1 by never routing S1 to the cloud', () => {
    const text = 'see build-node.internal for logs'
    const policy = { allowCloudAtTier: 'S0' as SensitivityTier }
    expect(
      routeRequest(text, {
        policy,
        localAvailable: true,
        cloudAvailable: true,
        complexity: 'hard'
      }).route
    ).toBe('local')
    expect(
      routeRequest(text, {
        policy,
        localAvailable: false,
        cloudAvailable: true,
        complexity: 'hard'
      }).route
    ).toBe('block')
  })

  it('routes S0 simple work local-first and S0 hard work to the cloud', () => {
    const text = 'summarise this paragraph'
    expect(
      routeRequest(text, { localAvailable: true, complexity: 'simple' }).route
    ).toBe('local')
    expect(
      routeRequest(text, { localAvailable: true, complexity: 'hard' }).route
    ).toBe('cloud')
    expect(routeRequest(text, { localAvailable: true }).route).toBe('cloud')
    expect(
      routeRequest(text, {
        localAvailable: false,
        complexity: 'simple'
      }).route
    ).toBe('cloud')
  })

  it('falls back to local for S0 when the cloud is unavailable, else blocks', () => {
    const text = 'summarise this paragraph'
    const local = routeRequest(text, {
      localAvailable: true,
      cloudAvailable: false,
      complexity: 'hard'
    })
    expect(local.route).toBe('local')
    expect(local.destination).toBe('local-model')

    const blocked = routeRequest(text, {
      localAvailable: false,
      cloudAvailable: false,
      complexity: 'hard'
    })
    expect(blocked.route).toBe('block')
    expect(blocked.destination).toBe('blocked')
  })

  it('uses custom model references from the policy', () => {
    const policy = {
      localModelRef: 'on-device-model',
      cloudModelRef: 'remote-model'
    }
    expect(
      routeRequest(`key ${SK_TOKEN}`, { policy, localAvailable: true }).destination
    ).toBe('on-device-model')
    expect(
      routeRequest('summarise this', { policy, localAvailable: true }).destination
    ).toBe('remote-model')
  })

  it('never embeds raw input in any decision serialisation', () => {
    const text =
      `key ${SK_TOKEN} card ${CARD_VALID} iban ${IBAN_SAMPLE} id ${SSN_SAMPLE} ` +
      `mail ${EMAIL_SAMPLE} phone +1 555-123-4567`
    const decision = routeRequest(text, { localAvailable: true })
    const serialised = JSON.stringify(decision)
    for (const raw of [SK_TOKEN, CARD_VALID, IBAN_SAMPLE, SSN_SAMPLE, EMAIL_SAMPLE]) {
      expect(serialised).not.toContain(raw)
    }
    expect(decision.explanation).not.toContain('555-123-4567')
  })
})

describe('policy validation', () => {
  it("throws SensitivityRouterError when allowCloudAtTier is 'S3'", () => {
    expect(() =>
      routeRequest('hello', {
        policy: { allowCloudAtTier: 'S3' },
        localAvailable: true
      })
    ).toThrow(SensitivityRouterError)
    expect(() => new SensitivityRouter({ policy: { allowCloudAtTier: 'S3' } })).toThrow(
      SensitivityRouterError
    )
  })

  it('throws SensitivityRouterError for an unknown tier string', () => {
    const bad = 'S9' as unknown as SensitivityTier
    expect(() =>
      routeRequest('hello', { policy: { allowCloudAtTier: bad }, localAvailable: true })
    ).toThrow(SensitivityRouterError)
    expect(() => new SensitivityRouter({ policy: { allowCloudAtTier: bad } })).toThrow(
      SensitivityRouterError
    )
  })

  it('names the error SensitivityRouterError', () => {
    let caught: unknown
    try {
      new SensitivityRouter({ policy: { allowCloudAtTier: 'S3' } })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SensitivityRouterError)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe('SensitivityRouterError')
  })
})

describe('SensitivityRouter ledger', () => {
  const fixedNow = (): Date => new Date('2026-12-14T10:00:00.000Z')

  it('records byte counts, tiers, routes and destinations without content', () => {
    const router = new SensitivityRouter({ now: fixedNow })
    const emailText = `mail ${EMAIL_SAMPLE}`
    router.decide(emailText, { localAvailable: true, cloudAvailable: true })
    router.decide('summarise this', { localAvailable: true, complexity: 'hard' })
    router.decide(`key ${SK_TOKEN}`, { localAvailable: false, cloudAvailable: true })

    const ledger = router.ledger()
    expect(ledger).toHaveLength(3)
    expect(ledger[0]).toEqual({
      at: '2026-12-14T10:00:00.000Z',
      tier: 'S2',
      route: 'local',
      destination: 'local-model',
      categories: ['pii'],
      bytes: Buffer.byteLength(emailText, 'utf8')
    })
    expect(ledger[1]).toMatchObject({ tier: 'S0', route: 'cloud' })
    expect(ledger[2]).toMatchObject({
      tier: 'S3',
      route: 'block',
      destination: 'blocked'
    })

    const serialised = JSON.stringify(ledger)
    expect(serialised).not.toContain(EMAIL_SAMPLE)
    expect(serialised).not.toContain(SK_TOKEN)
    expect(serialised).not.toContain('summarise this')
  })

  it('summarises ledger counts by route and tier with all keys present', () => {
    const router = new SensitivityRouter({ now: fixedNow })
    router.decide(`mail ${EMAIL_SAMPLE}`, { localAvailable: true })
    router.decide('summarise this', { localAvailable: true, complexity: 'hard' })
    router.decide('see build-node.internal', {
      localAvailable: true,
      complexity: 'hard'
    })
    router.decide(`key ${SK_TOKEN}`, { localAvailable: false })

    expect(router.summary()).toEqual({
      total: 4,
      byRoute: { local: 1, cloud: 2, 'redacted-cloud': 0, block: 1 },
      byTier: { S0: 1, S1: 1, S2: 1, S3: 1 }
    })
  })

  it('returns defensive copies from ledger()', () => {
    const router = new SensitivityRouter({ now: fixedNow })
    router.decide(`mail ${EMAIL_SAMPLE}`, { localAvailable: true })
    const copy = router.ledger()
    copy[0].categories.push('tampered')
    copy[0].bytes = 999999
    expect(router.ledger()[0].categories).toEqual(['pii'])
    expect(router.ledger()[0].bytes).toBe(
      Buffer.byteLength(`mail ${EMAIL_SAMPLE}`, 'utf8')
    )
  })

  it('clears the ledger back to an empty zeroed summary', () => {
    const router = new SensitivityRouter({ now: fixedNow })
    router.decide('summarise this', { localAvailable: true })
    router.clearLedger()
    expect(router.ledger()).toEqual([])
    expect(router.summary()).toEqual({
      total: 0,
      byRoute: { local: 0, cloud: 0, 'redacted-cloud': 0, block: 0 },
      byTier: { S0: 0, S1: 0, S2: 0, S3: 0 }
    })
  })

  it('bounds the egress ledger and counts only retained entries', () => {
    const router = new SensitivityRouter({ now: () => new Date('2026-01-01T00:00:00.000Z'), maxLedgerEntries: 3 })
    for (let i = 0; i < 5; i += 1) {
      router.decide(`plain request ${i}`, { localAvailable: true })
    }
    expect(router.ledger()).toHaveLength(3)
    expect(router.summary().total).toBe(3)
  })

  it('rejects an invalid ledger cap and an invalid clock with a typed error', () => {
    expect(
      () => new SensitivityRouter({ maxLedgerEntries: 0 })
    ).toThrow(SensitivityRouterError)
    const router = new SensitivityRouter({ now: () => new Date(Number.NaN) })
    expect(() => router.decide('plain request', { localAvailable: true })).toThrow(
      SensitivityRouterError
    )
    expect(router.ledger()).toEqual([])
  })

  it('records redacted-cloud decisions and measures multibyte text in bytes', () => {
    const router = new SensitivityRouter({
      now: fixedNow,
      policy: { redactSensitiveForCloud: true }
    })
    const text = 'café — mail ada@example.com'
    const decision = router.decide(text, { localAvailable: false, cloudAvailable: true })
    expect(decision.route).toBe('redacted-cloud')
    const entry = router.ledger()[0]
    expect(entry.route).toBe('redacted-cloud')
    expect(entry.bytes).toBe(Buffer.byteLength(text, 'utf8'))
    expect(entry.bytes).toBeGreaterThan(text.length)
  })

  it('honours a per-call redaction override without changing the router policy', () => {
    const router = new SensitivityRouter({ now: fixedNow })
    const text = `mail ${EMAIL_SAMPLE}`
    /* the configured policy stays fail-closed... */
    expect(router.decide(text, { localAvailable: false, cloudAvailable: true }).route).toBe(
      'block'
    )
    /* ...while one call can ask the documented S2 redacted-cloud question */
    const redacted = router.decide(
      text,
      { localAvailable: false, cloudAvailable: true },
      { redactSensitiveForCloud: true }
    )
    expect(redacted.route).toBe('redacted-cloud')
    expect(redacted.destination).toBe('cloud-model')
    /* the next call is back on the configured policy */
    expect(router.decide(text, { localAvailable: false, cloudAvailable: true }).route).toBe(
      'block'
    )
    expect(router.summary().byRoute).toMatchObject({ 'redacted-cloud': 1, block: 2 })
  })

  it("says why S2 cannot go to the cloud when redaction is off", () => {
    const router = new SensitivityRouter({ now: fixedNow })
    const decision = router.decide(`mail ${EMAIL_SAMPLE}`, {
      localAvailable: false,
      cloudAvailable: true
    })
    expect(decision.route).toBe('block')
    expect(decision.explanation).toContain('NOT sent anywhere')
    expect(decision.explanation).toContain('redactSensitiveForCloud')
    expect(decision.explanation).not.toContain(EMAIL_SAMPLE)
  })
})
