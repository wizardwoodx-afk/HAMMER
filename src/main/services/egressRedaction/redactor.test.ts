import { describe, expect, it } from 'vitest'
import { EgressRedactor } from './redactor'
import { EgressRedactionGateway } from './gatewayServer'

describe('EgressRedactor', () => {
  it('masks API keys, file paths, and emails with reversible tokens', () => {
    const redactor = new EgressRedactor()
    const raw = 'User alice@example.com working on C:\\Users\\Alice\\project with key sk-ant-api03-abcdef12345678901234567890'

    const result = redactor.redact(raw)
    expect(result.redactionCount).toBe(3)
    expect(result.redactedText).toContain('[REDACTED_EMAIL_')
    expect(result.redactedText).toContain('[REDACTED_PATH_')
    expect(result.redactedText).toContain('[REDACTED_APIKEY_')
    expect(result.redactedText).not.toContain('alice@example.com')
    expect(result.redactedText).not.toContain('sk-ant-api03-')

    // Restores faithfully
    const restored = redactor.restore(result.redactedText, result.reverseMap)
    expect(restored).toBe(raw)
  })

  it('computes prompt SHA256 hashes pre and post redaction', () => {
    const redactor = new EgressRedactor()
    const result = redactor.redact('Hello secret key sk-1234567890abcdef1234567890')
    expect(result.promptHashBefore).toBeTruthy()
    expect(result.promptHashAfter).toBeTruthy()
    expect(result.promptHashBefore).not.toBe(result.promptHashAfter)
  })
})

describe('EgressRedactionGateway', () => {
  it('reports status and limits disclosure plainly', () => {
    const gateway = new EgressRedactionGateway()
    const status = gateway.getStatus()
    expect(status.enabled).toBe(true)
    expect(status.disclaimer).toContain('Covers LLM provider egress traffic only')
  })
})
