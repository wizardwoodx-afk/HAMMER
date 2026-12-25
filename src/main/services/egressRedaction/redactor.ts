import { createHash } from 'node:crypto'

export interface RedactionResult {
  redactedText: string
  redactionMap: Map<string, string>
  reverseMap: Map<string, string>
  redactionCount: number
  promptHashBefore: string
  promptHashAfter: string
}

const API_KEY_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{20,}/g,
  /AIza[0-9A-Za-z-_]{35}/g,
  /ghp_[a-zA-Z0-9]{36}/g,
  /glpat-[a-zA-Z0-9_-]{20,}/g,
  /xox[baprs]-[0-9a-zA-Z-]{10,}/g
]

const PATH_PATTERNS = [
  /[A-Za-z]:\\(?:Users|home|Projects|source|code)\\[^\s"'<>\n\r]+/g,
  /\/(?:Users|home|root)\/[^\s"'<>\n\r]+/g
]

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g

const IP_PATTERN = /\b(?:10|192\.168|172\.(?:1[6-9]|2[0-9]|3[01]))\.\d{1,3}\.\d{1,3}\b/g

const CREDIT_CARD_PATTERNS = [
  /\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|6(?:011|5[0-9]{2})[0-9]{12})\b/g,
  /* The pattern above only matches an unbroken digit run, so the form a person
   * actually pastes — `4111 1111 1111 1111` — was never redacted. Grouped
   * cards are matched explicitly rather than by making separators optional
   * everywhere, because `4\d{3}[ -]?\d{4}…` would also fire on timestamps and
   * part numbers. */
  /\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/g,
  /\b3[47]\d{2}[ -]\d{6}[ -]\d{5}\b/g
]

const SSN_PATTERNS = [
  /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g
]

const PRIVATE_KEY_PATTERNS = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]+?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g
]

const JWT_PATTERNS = [
  /\beyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g
]

const AWS_KEY_PATTERNS = [
  /\bAKIA[0-9A-Z]{16}\b/g
]

/**
 * The pattern tables, exported so the same rules can run on every surface the
 * app touches — not only on the way to a model provider. A rule that lives in a
 * private constant can only ever guard the one function that reads it; this is
 * the list the gateway, the tool path and the memory writer all draw from, so
 * "what counts as a secret" has one answer.
 */
export const DLP_PATTERNS = {
  apiKey: API_KEY_PATTERNS,
  path: PATH_PATTERNS,
  email: [EMAIL_PATTERN],
  internalIp: [IP_PATTERN],
  card: CREDIT_CARD_PATTERNS,
  ssn: SSN_PATTERNS,
  privateKey: PRIVATE_KEY_PATTERNS,
  jwt: JWT_PATTERNS,
  awsKey: AWS_KEY_PATTERNS
} satisfies Record<string, RegExp[]>

export type DlpPatternKind = keyof typeof DLP_PATTERNS

export const DLP_PATTERN_KINDS = Object.keys(DLP_PATTERNS) as DlpPatternKind[]

function sha256(str: string): string {
  return createHash('sha256').update(str, 'utf8').digest('hex')
}

export class EgressRedactor {
  private keyCounter = 1
  private pathCounter = 1
  private emailCounter = 1
  private ipCounter = 1
  private cardCounter = 1
  private ssnCounter = 1
  private privKeyCounter = 1
  private jwtCounter = 1
  private awsCounter = 1

  redact(text: string): RedactionResult {
    const promptHashBefore = sha256(text)
    const redactionMap = new Map<string, string>()
    const reverseMap = new Map<string, string>()

    let working = text

    // 1. Redact API keys
    for (const pattern of API_KEY_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_APIKEY_${this.keyCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    // 2. Redact File Paths
    for (const pattern of PATH_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_PATH_${this.pathCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    // 3. Redact Emails
    working = working.replace(EMAIL_PATTERN, (match) => {
      if (!redactionMap.has(match)) {
        const token = `[REDACTED_EMAIL_${this.emailCounter++}]`
        redactionMap.set(match, token)
        reverseMap.set(token, match)
      }
      return redactionMap.get(match)!
    })

    // 4. Redact Internal IPs
    working = working.replace(IP_PATTERN, (match) => {
      if (!redactionMap.has(match)) {
        const token = `[REDACTED_IP_${this.ipCounter++}]`
        redactionMap.set(match, token)
        reverseMap.set(token, match)
      }
      return redactionMap.get(match)!
    })

    // 5. Redact Credit Cards (PCI-DSS)
    for (const pattern of CREDIT_CARD_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_CARD_${this.cardCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    // 6. Redact SSNs (PII)
    for (const pattern of SSN_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_SSN_${this.ssnCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    // 7. Redact Private Cryptographic Keys
    for (const pattern of PRIVATE_KEY_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_PRIVATE_KEY_${this.privKeyCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    // 8. Redact JWTs & Cloud Credentials
    for (const pattern of JWT_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_JWT_${this.jwtCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }
    for (const pattern of AWS_KEY_PATTERNS) {
      working = working.replace(pattern, (match) => {
        if (!redactionMap.has(match)) {
          const token = `[REDACTED_AWS_${this.awsCounter++}]`
          redactionMap.set(match, token)
          reverseMap.set(token, match)
        }
        return redactionMap.get(match)!
      })
    }

    const promptHashAfter = sha256(working)

    return {
      redactedText: working,
      redactionMap,
      reverseMap,
      redactionCount: redactionMap.size,
      promptHashBefore,
      promptHashAfter
    }
  }

  restore(text: string, reverseMap: Map<string, string>): string {
    let restored = text
    for (const [token, original] of reverseMap.entries()) {
      restored = restored.replaceAll(token, original)
    }
    return restored
  }
}
