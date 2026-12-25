/**
 * SelfImpulse Enterprise DLP & Redaction Engine: Scans prompts, tool args, and memory writes.
 */

import { RedactionRule } from '../../../shared/selfimpulseCowork/contracts'

export interface DlpScanResult {
  hasSensitiveData: boolean
  categoriesDetected: Array<'pii' | 'secret' | 'financial' | 'source_code'>
  sanitizedText: string
  redactions: RedactionRule[]
}

const REGEX_PATTERNS = {
  ssn: /\b\d{3}-\d{2}-\d{4}\b/g,
  creditCard: /\b(?:\d{4}[ -]?){3}\d{4}\b/g,
  apiKey: /\b(?:AKIA[0-9A-Z]{16}|ghp_[0-9a-zA-Z]{36}|bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.?[A-Za-z0-9\-_=]*)\b/gi,
  privateKey: /-----BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY-----[\s\S]*?-----END\s+(?:RSA\s+)?PRIVATE\s+KEY-----/g,
  email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g
}

export class SelfImpulseDlpScanner {
  public scan(text: string): DlpScanResult {
    let sanitized = text
    const categories: Set<'pii' | 'secret' | 'financial' | 'source_code'> = new Set()
    const redactions: RedactionRule[] = []

    if (REGEX_PATTERNS.privateKey.test(sanitized)) {
      categories.add('secret')
      sanitized = sanitized.replace(REGEX_PATTERNS.privateKey, '[REDACTED_PRIVATE_KEY]')
      redactions.push({ field: 'content', pattern: 'privateKey', replacement: '[REDACTED_PRIVATE_KEY]' })
    }

    if (REGEX_PATTERNS.apiKey.test(sanitized)) {
      categories.add('secret')
      sanitized = sanitized.replace(REGEX_PATTERNS.apiKey, '[REDACTED_API_SECRET]')
      redactions.push({ field: 'content', pattern: 'apiKey', replacement: '[REDACTED_API_SECRET]' })
    }

    if (REGEX_PATTERNS.creditCard.test(sanitized)) {
      categories.add('financial')
      sanitized = sanitized.replace(REGEX_PATTERNS.creditCard, '[REDACTED_CARD_NUMBER]')
      redactions.push({ field: 'content', pattern: 'creditCard', replacement: '[REDACTED_CARD_NUMBER]' })
    }

    if (REGEX_PATTERNS.ssn.test(sanitized)) {
      categories.add('pii')
      sanitized = sanitized.replace(REGEX_PATTERNS.ssn, '[REDACTED_SSN]')
      redactions.push({ field: 'content', pattern: 'ssn', replacement: '[REDACTED_SSN]' })
    }

    return {
      hasSensitiveData: categories.size > 0,
      categoriesDetected: Array.from(categories),
      sanitizedText: sanitized,
      redactions
    }
  }

  public scanObject(obj: unknown): { sanitized: unknown; redactions: RedactionRule[] } {
    if (typeof obj === 'string') {
      const res = this.scan(obj)
      return { sanitized: res.sanitizedText, redactions: res.redactions }
    }
    if (obj === null || typeof obj !== 'object') {
      return { sanitized: obj, redactions: [] }
    }
    if (Array.isArray(obj)) {
      const allRedactions: RedactionRule[] = []
      const sanitizedArr = obj.map((item) => {
        const res = this.scanObject(item)
        allRedactions.push(...res.redactions)
        return res.sanitized
      })
      return { sanitized: sanitizedArr, redactions: allRedactions }
    }

    const record = obj as Record<string, unknown>
    const sanitizedObj: Record<string, unknown> = {}
    const allRedactions: RedactionRule[] = []

    for (const [key, val] of Object.entries(record)) {
      const res = this.scanObject(val)
      sanitizedObj[key] = res.sanitized
      allRedactions.push(...res.redactions)
    }

    return { sanitized: sanitizedObj, redactions: allRedactions }
  }
}
