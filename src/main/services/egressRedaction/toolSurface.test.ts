/**
 * The data-loss rules on the three surfaces the app actually touches: arguments
 * going in, results coming out, and what gets written into memory.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DLP_RULES,
  MAX_SCANNED_BYTES,
  boundedSource,
  buildRules,
  detokenise,
  dlpRuleCount,
  guardMemoryWrite,
  guardToolArgs,
  guardToolResult,
  scanText,
  type DlpRule,
  type UserPatternConfig
} from './toolSurface'

const CARD = '4111 1111 1111 1111'
const SSN = '030-55-9830'
const EMAIL = 'patient.name@example-clinic.org'
const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const PRIVATE_KEY = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxyz\n-----END RSA PRIVATE KEY-----'

describe('the rule table', () => {
  it('carries one rule per built-in category, from the egress engine’s own patterns', () => {
    expect(dlpRuleCount()).toBe(DEFAULT_DLP_RULES.length)
    expect(DEFAULT_DLP_RULES.map((rule) => rule.kind)).toEqual([
      'apiKey',
      'path',
      'email',
      'internalIp',
      'card',
      'ssn',
      'privateKey',
      'jwt',
      'awsKey'
    ])
  })

  it('names each category in words a person reads, not in a pattern name', () => {
    for (const rule of DEFAULT_DLP_RULES) {
      expect(rule.plainName).toBeTruthy()
      expect(rule.plainName).not.toMatch(/regex|pattern|capability|principal|digest|clearance|attenuation/)
    }
  })
})

describe('arguments going into a tool', () => {
  it('redacts identity data in a body of text and leaves the text usable', () => {
    const guarded = guardToolArgs({
      note: `Call ${EMAIL} about ${SSN}; card on file ${CARD}.`
    })
    expect(guarded.blocked).toBe(false)
    expect(guarded.args.note).not.toContain(EMAIL)
    expect(guarded.args.note).not.toContain(SSN)
    expect(guarded.args.note).not.toContain(CARD)
    expect(guarded.args.note).toContain('[removed: a national ID number]')
    expect(guarded.findings.map((finding) => finding.kind).sort()).toEqual(['card', 'email', 'ssn'])
  })

  it('blocks a step that would hand a secret to a tool', () => {
    const guarded = guardToolArgs({
      tool: 'send_email',
      body: `use the key ${KEY} to log in`
    })
    expect(guarded.blocked).toBe(true)
    expect(guarded.blockReason).toMatch(/access key for an online service/)
    /* The blocked arguments are not what runs; the caller stops first. */
    expect(guarded.args.body).not.toContain(KEY)
  })

  it('does not mask a path or a command, because a masked location is not a location', () => {
    const guarded = guardToolArgs({
      path: `C:\\Users\\Nurse\\${SSN} notes.md`,
      command: `dir C:\\Users\\Nurse`,
      body: `the number is ${SSN}`
    })
    expect(guarded.args.path).toBe(`C:\\Users\\Nurse\\${SSN} notes.md`)
    expect(guarded.args.command).toBe('dir C:\\Users\\Nurse')
    expect(guarded.args.body).not.toContain(SSN)
  })

  it('walks nested objects and arrays to a bounded depth', () => {
    const guarded = guardToolArgs({
      outer: { list: [{ text: `email ${EMAIL}` }], keep: 1 },
      deep: { a: { b: { c: { d: { e: { f: { text: `email ${EMAIL}` } } } } } } }
    })
    const nestedArgs = guarded.args as unknown as {
      outer: { list: { text: string }[]; keep: number }
      deep: { a: { b: { c: { d: { e: { f: { text: string } } } } } } }
    }
    expect(nestedArgs.outer.list[0].text).not.toContain(EMAIL)
    expect(nestedArgs.outer.keep).toBe(1)
    /* Past the depth cap it stops rather than recursing forever. */
    expect(nestedArgs.deep.a.b.c.d.e.f.text).toContain(EMAIL)
  })

  it('leaves a clean call untouched', () => {
    const args = { path: 'C:/notes/todo.md', content: 'buy more ink' }
    const guarded = guardToolArgs(args)
    expect(guarded.findings).toEqual([])
    expect(guarded.args).toEqual(args)
    expect(guarded.blocked).toBe(false)
  })
})

describe('results coming out of a tool', () => {
  it('takes identity data out of a scraped page before it enters the conversation', () => {
    const result = guardToolResult(
      `Records: ${EMAIL}, ${SSN}. Also a key: ${KEY.slice(0, 20)}…`
    )
    expect(result.findings.map((finding) => finding.kind)).toEqual(
      expect.arrayContaining(['email', 'ssn'])
    )
    expect(result.text).not.toContain(EMAIL)
    expect(result.text).not.toContain(SSN)
    /* Redaction here, not a block: a page that mentions an address is still a
     * page the person asked for. */
    expect(result.blocked).toBe(false)
  })

  it('removes a private key from a file read', () => {
    const result = guardToolResult(`here is the file:\n${PRIVATE_KEY}\nend`)
    expect(result.text).not.toContain('MIIEowIBAAKCAQEA')
    expect(result.text).toContain('[removed: a private key]')
    expect(result.blocked).toBe(true)
    expect(result.blockReason).toMatch(/what came back contains a private key/)
  })

  it('never re-masks its own output', () => {
    const once = guardToolResult(`contact ${EMAIL} now`)
    expect(once.text).toBe('contact [removed: an email address] now')
    const twice = scanText(once.text, { surface: 'tool-result' })
    /* The placeholder is not itself a finding: a second pass changes nothing. */
    expect(twice.findings).toEqual([])
    expect(twice.text).toBe(once.text)
  })
})

describe('writes into memory', () => {
  it('masks identity data and refuses a secret', () => {
    const masked = guardMemoryWrite(`the patient's number is ${SSN}`)
    expect(masked.text).not.toContain(SSN)
    expect(masked.blocked).toBe(false)

    const refused = guardMemoryWrite(`store this so I can use it later: ${KEY}`)
    expect(refused.blocked).toBe(true)
    expect(refused.blockReason).toMatch(/what was being saved/)
  })
})

describe('the three actions', () => {
  it('tokenise replaces, remembers, and gives the text back', () => {
    const rules: DlpRule[] = [
      {
        id: 'dlp-custom-clinic-id',
        kind: 'custom',
        plainName: 'a patient reference',
        patterns: [/PAT-\d{6}/g],
        action: 'tokenise',
        surfaces: ['tool-args', 'tool-result', 'memory-write', 'provider-egress']
      }
    ]
    const scanned = scanText('book PAT-123456 and PAT-123456 again', { surface: 'memory-write', rules })
    expect(scanned.text).toBe('book [[dlp-custom-1]] and [[dlp-custom-1]] again')
    expect([...scanned.tokens.entries()]).toEqual([['[[dlp-custom-1]]', 'PAT-123456']])
    expect(detokenise(scanned.text, scanned.tokens)).toBe('book PAT-123456 and PAT-123456 again')
  })

  it('block refuses without rewriting the rest of the text', () => {
    const rules: DlpRule[] = [
      {
        id: 'dlp-custom-order',
        kind: 'custom',
        plainName: 'an order number',
        patterns: [/ORDER-\d+/g],
        action: 'block',
        surfaces: ['tool-args']
      }
    ]
    const guarded = scanText(`ship ORDER-99 today`, { surface: 'tool-args', rules })
    expect(guarded.blocked).toBe(true)
    expect(guarded.text).not.toContain('ORDER-99')
  })
})

describe('user-defined patterns', () => {
  const user: UserPatternConfig = {
    id: 'staff-number',
    plainName: 'a staff number',
    source: 'EMP-\\d{5}',
    action: 'redact'
  }

  it('joins the table and fires', () => {
    const built = buildRules([user])
    expect(built.rejected).toEqual([])
    expect(built.rules).toHaveLength(DEFAULT_DLP_RULES.length + 1)
    const scanned = scanText(`badge EMP-00123`, { surface: 'memory-write', rules: built.rules })
    expect(scanned.text).toBe('badge [removed: a staff number]')
  })

  it('refuses a pattern that does not compile, and says why', () => {
    const built = buildRules([{ ...user, source: 'EMP-(\\d{5}' }])
    expect(built.rules).toHaveLength(DEFAULT_DLP_RULES.length)
    expect(built.rejected[0]).toMatch(/not a readable pattern/)
  })

  it('refuses a pattern that would match everything', () => {
    const built = buildRules([{ ...user, source: '.*' }])
    expect(built.rejected[0]).toMatch(/matches nothing at all/)
  })

  it('refuses an absurdly long pattern instead of trusting it', () => {
    const built = buildRules([{ ...user, source: 'A'.repeat(500) }])
    expect(built.rejected[0]).toMatch(/longer than 400 characters/)
  })

  it('drops flags that would make it unsafe and keeps the global one', () => {
    const built = buildRules([{ ...user, flags: 'gu' }])
    const rule = built.rules.find((entry) => entry.id === 'dlp-custom-staff-number')
    expect(rule?.patterns[0].flags).toContain('g')
  })
})

describe('determinism and bounds', () => {
  it('produces the same answer twice from the same bytes', () => {
    const text = `${EMAIL} ${SSN} ${CARD}`
    const first = scanText(text, { surface: 'tool-result' })
    const second = scanText(text, { surface: 'tool-result' })
    expect(second).toEqual(first)
  })

  it('scans a bounded window, keeps the whole text, and says which part it read', () => {
    const huge = `${'a'.repeat(1_000_000)}${EMAIL}`
    const started = Date.now()
    const scanned = scanText(huge, { surface: 'tool-result' })
    const elapsedMs = Date.now() - started
    expect(scanned.truncated).toBe(true)
    expect(scanned.scannedBytes).toBe(MAX_SCANNED_BYTES)
    /* The address sits past the window, so it was not seen — and the result
     * says so instead of reporting a clean scan. */
    expect(scanned.findings).toEqual([])
    expect(scanned.text).toBe(huge)
    expect(elapsedMs, 'a bounded scan must not stall a person’s turn').toBeLessThan(5_000)
  })

  it('bounds a pattern’s quantifiers so a long run of text cannot stall it', () => {
    expect(boundedSource('[a-zA-Z0-9._%+-]+@x')).toBe('[a-zA-Z0-9._%+-]{1,400}@x')
    expect(boundedSource('sk-[a-zA-Z0-9_-]{20,}')).toBe('sk-[a-zA-Z0-9_-]{20,2020}')
    /* A fixed quantifier is left exactly as it was written. */
    expect(boundedSource('AIza[0-9A-Za-z-_]{35}')).toBe('AIza[0-9A-Za-z-_]{35}')
  })

  it('does not carry a match position from one call into the next', () => {
    const text = `${EMAIL} and ${EMAIL}`
    expect(scanText(text, { surface: 'tool-result' }).findings[0].count).toBe(2)
    /* A second call on the same rule must find the same two, not zero. */
    expect(scanText(text, { surface: 'tool-result' }).findings[0].count).toBe(2)
  })

  it('a refusal is written in words a nurse or a shop manager would read', () => {
    const guarded = guardToolArgs({ body: `the key is ${KEY}` })
    expect(guarded.blockReason).toBeTruthy()
    expect(guarded.blockReason).not.toMatch(/DLP|regex|capability|principal|digest|clearance|attenuation|tokenise/)
  })
})
