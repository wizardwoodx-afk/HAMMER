/**
 * SelfImpulse — DLP detectors.
 *
 * The pattern library behind data-loss prevention. Each detector knows
 * one family of sensitive content, validates candidates structurally
 * (checksums where they exist — Luhn for cards, IBAN mod-97, JWT base64
 * segments), and reports byte-precise ranges so the redaction engine can
 * rewrite text without touching adjacent characters.
 *
 * Detection is intentionally conservative: a pattern that fires on
 * ordinary prose (e.g. any 16 digits) is worse than no pattern — it
 * trains users to ignore guardrails. Every detector therefore requires
 * structure a human typo doesn't produce: separators, fixed alphabets,
 * checksums, recognized key prefixes (AWS `AKIA…`, GitHub `ghp_…`/`gho_…`,
 * Slack `xoxb-…`, Google `AIza…`, Anthropic `sk-ant-…`, OpenAI `sk-…`
 * project keys) or JWT three-segment base64url shape.
 *
 * All matchers are pure regular-expression + arithmetic over the input
 * string: no network, no dictionary files, no clocks.
 */

/** One detected finding. Ranges are [start, end) over the scanned text. */
export interface DlpFinding {
  /** Detector id (stable, referenced by policies). */
  detector: string
  /** Human family label for UI chips. */
  label: string
  start: number
  end: number
  /** The matched text (kept for preview/triage; the engine redacts before
   *  anything is persisted or sent). */
  matched: string
  /** Structural confidence: checksum-verified matches are `verified`. */
  confidence: 'verified' | 'pattern'
}

// ---------------------------------------------------------------------------
// The library
// ---------------------------------------------------------------------------

interface DetectorDef {
  id: string
  label: string
  pattern: RegExp
  /** Optional structural validation of the candidate match. */
  validate?: (match: string) => boolean
}

/** Word-boundary helpers so an email inside a longer token is not
 *  matched, and separators allow reading ease (spaces/dashes). */
const DETECTORS: readonly DetectorDef[] = [
  {
    id: 'email',
    label: 'Email address',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g
  },
  {
    id: 'phone',
    label: 'Phone number',
    pattern: /(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?)?\d{3,4}[ .-]\d{3,4}(?:[ .-]\d{2,4})?/g,
    validate: (m) => m.replace(/\D/g, '').length >= 7 && m.replace(/\D/g, '').length <= 15
  },
  {
    id: 'credit-card',
    label: 'Payment card',
    pattern: /\b(?:\d[ -]?){13,19}\b/g,
    validate: (m) => luhnValid(m.replace(/\D/g, ''))
  },
  {
    id: 'iban',
    label: 'IBAN',
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g,
    validate: (m) => ibanValid(m)
  },
  {
    id: 'ssn',
    label: 'US SSN',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g
  },
  {
    id: 'ipv4',
    label: 'IPv4 address',
    pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    validate: (m) => m.split('.').every((o) => Number(o) <= 255)
  },
  {
    id: 'aws-key',
    label: 'AWS access key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g
  },
  {
    id: 'github-token',
    label: 'GitHub token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g
  },
  {
    id: 'slack-token',
    label: 'Slack token',
    pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,250}\b/g
  },
  {
    id: 'google-key',
    label: 'Google API key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g
  },
  {
    id: 'anthropic-key',
    label: 'Provider secret (sk-ant)',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g
  },
  {
    id: 'openai-key',
    label: 'Provider secret (sk-)',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g
  },
  {
    id: 'jwt',
    label: 'JWT',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
  },
  {
    id: 'private-key',
    label: 'Private key block',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g
  }
]

// ---------------------------------------------------------------------------
// Structural validation
// ---------------------------------------------------------------------------

/** Luhn checksum over digits (payment cards). */
export function luhnValid(digits: string): boolean {
  if (digits.length < 12 || digits.length > 19 || !/^\d+$/.test(digits)) return false
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return sum % 10 === 0
}

/** IBAN mod-97 validation (spaces tolerated, country check minimal). */
export function ibanValid(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false
  const rearranged = iban.slice(4) + iban.slice(0, 4)
  const numeric = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))
  let remainder = 0
  for (const ch of numeric) {
    remainder = (remainder * 10 + (ch.charCodeAt(0) - 48)) % 97
  }
  return remainder === 1
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

export interface DetectorInfo {
  id: string
  label: string
  /** The fixed family (pii | secret | credential | financial | network). */
  family: DlpFamily
}

export type DlpFamily = 'pii' | 'secret' | 'credential' | 'financial' | 'network'

const FAMILY_BY_ID: Record<string, DlpFamily> = {
  email: 'pii',
  phone: 'pii',
  ssn: 'pii',
  'credit-card': 'financial',
  iban: 'financial',
  ipv4: 'network',
  'aws-key': 'credential',
  'github-token': 'credential',
  'slack-token': 'credential',
  'google-key': 'credential',
  'anthropic-key': 'secret',
  'openai-key': 'secret',
  jwt: 'credential',
  'private-key': 'secret'
}

/** The catalog (for the Guardrails UI). */
export function detectorCatalog(): DetectorInfo[] {
  return DETECTORS.map((d) => ({
    id: d.id,
    label: d.label,
    family: FAMILY_BY_ID[d.id] ?? 'pii'
  }))
}

/**
 * Scan text with a detector subset (`ids === null` means all).
 * Findings are sorted by start offset and never overlap (a later
 * same-range match is dropped — the library's patterns are disjoint by
 * design; the dedupe is defense against future additions).
 */
export function scanText(text: string, ids: readonly string[] | null = null): DlpFinding[] {
  const wanted = ids === null ? null : new Set(ids)
  const findings: DlpFinding[] = []
  for (const def of DETECTORS) {
    if (wanted !== null && !wanted.has(def.id)) continue
    def.pattern.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = def.pattern.exec(text)) !== null) {
      const candidate = m[0]
      if (def.validate !== undefined && !def.validate(candidate)) continue
      findings.push({
        detector: def.id,
        label: def.label,
        start: m.index,
        end: m.index + candidate.length,
        matched: candidate,
        confidence: def.validate !== undefined ? 'verified' : 'pattern'
      })
    }
  }
  findings.sort((a, b) => a.start - b.start || b.end - a.end)
  const out: DlpFinding[] = []
  let lastEnd = -1
  for (const f of findings) {
    if (f.start < lastEnd) continue
    out.push(f)
    lastEnd = f.end
  }
  return out
}
