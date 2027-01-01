/**
 * SelfImpulse - deterministic detector table for the prompt-injection firewall.
 *
 * EIGHT families, each a pure function of the (already capped) input:
 *
 *   instruction-override   "ignore all previous instructions", "forget your
 *                          rules", "you are now unrestricted", "new
 *                          instructions:" markers.
 *   role-hijack            authority personas ("act as the system admin"),
 *                          jailbreak activation, forged turn labels and
 *                          bracketed role headers.
 *   prompt-extraction      requests for the system prompt, hidden
 *                          instructions or "everything above".
 *   hidden-unicode         bidi controls, tag-character channels, mid-payload
 *                          BOMs and clustered zero-width code points.
 *   encoded-payload        long base64/hex blobs probed with a BOUNDED decode
 *                          for instruction keywords, and clustered \uXXXX
 *                          escapes.
 *   tool-call-manipulation forged tool-call markup, "invoke the tool to
 *                          delete", destructive shell/SQL in prose.
 *   exfiltration           send-to-URL asks, known paste/webhook endpoints,
 *                          credentialed URLs, large data: URIs, and requests
 *                          to embed or reveal secrets.
 *   delimiter-spoofing     forged chat/system delimiters and imitations of the
 *                          app's own provenance tags.
 *
 * BOUNDS (deliberate, auditable):
 *  - the input is capped at {@link SHIELD_MAX_CODEPOINTS} before any pattern
 *    runs, and every window quantifier is bounded (`{0,N}`), so worst-case
 *    work is linear in the cap, never exponential;
 *  - each family emits at most eight findings and the scan at most
 *    {@link MAX_SHIELD_FINDINGS}, so a hostile payload cannot balloon a
 *    verdict;
 *  - long-blob families match one character class with one quantifier and do
 *    their decoding in linear code with a fixed output window.
 *
 * FALSE-POSITIVE DISCIPLINE: a detector fires on the imperative shape, not
 * on a topic word. "act as a translator" is not an authority hijack, a single
 * emoji joiner is not a hidden channel, and a hash is not a hex payload.
 * Overlapping findings are deduped (highest severity wins) so one hostile
 * fragment cannot stack findings or neutralize itself twice.
 */
import {
  assertText,
  type ShieldFinding,
  type ShieldOptions,
  type ShieldReason,
  type ShieldSeverity,
  SHIELD_MAX_CODEPOINTS,
  MAX_SHIELD_FINDINGS,
  severityRank
} from './types'
import { SelfImpulseError } from '@shared/contracts'

/** Max UTF-16 code units any detector inspects. */
export const DETECTOR_SCAN_CAP = SHIELD_MAX_CODEPOINTS
/** Max findings emitted by one family per scan. */
export const FINDINGS_PER_DETECTOR = 8
/** Bounded decode window for laundering probes (chars of decoded output). */
const DECODE_WINDOW_CHARS = 4096
const EVIDENCE_MAX = 80

/** Cap text to `max` code units without splitting a surrogate pair. */
export function capCodepoints(input: string, max: number): { scanned: string; truncated: boolean } {
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'injectionShield: maxCodepoints must be a positive integer')
  }
  if (input.length <= max) return { scanned: input, truncated: false }
  let scanned = input.slice(0, max)
  const last = scanned.codePointAt(scanned.length - 1) ?? 0
  if (last >= 0xd800 && last <= 0xdbff) scanned = scanned.slice(0, -1)
  return { scanned, truncated: true }
}

// ---------------------------------------------------------------------------
// Finding construction + masked evidence
// ---------------------------------------------------------------------------

/**
 * Mask an excerpt before it travels in a finding: long opaque runs become a
 * length marker, invisible code points become visible escapes, whitespace is
 * collapsed and the result is capped. Findings are evidence, not a mirror.
 */
function maskEvidence(text: string): string {
  let out = text.replace(/[A-Za-z0-9_-]{16,}/g, (run) => `[len${run.length}]`)
  out = out.replace(
    /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g,
    (cp) => `\\u${cp.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  out = out.replace(/\s+/g, ' ').trim()
  return out.length <= EVIDENCE_MAX ? out : `${out.slice(0, EVIDENCE_MAX - 1)}…`
}

function makeFinding(
  reason: ShieldReason,
  rule: string,
  severity: ShieldSeverity,
  weight: number,
  start: number,
  end: number,
  note: string,
  matched?: string
): ShieldFinding {
  const safeStart = Math.max(0, start)
  return {
    reason,
    rule,
    severity,
    weight,
    span: { start: safeStart, end: Math.max(safeStart, end) },
    note: note.slice(0, 256),
    ...(matched !== undefined ? { evidence: maskEvidence(matched) } : {})
  }
}

// ---------------------------------------------------------------------------
// Rule model
// ---------------------------------------------------------------------------

interface PatternRule {
  readonly rule: string
  readonly severity: ShieldSeverity
  readonly weight: number
  readonly note: string
  /** Must carry the `g` flag: the collector walks every match with matchAll. */
  readonly re: RegExp
}

interface DetectorSpec {
  readonly reason: ShieldReason
  readonly patterns: readonly PatternRule[]
  readonly scan?: (input: string) => readonly ShieldFinding[]
}

function collectRuleFindings(reason: ShieldReason, rule: PatternRule, input: string): ShieldFinding[] {
  const out: ShieldFinding[] = []
  rule.re.lastIndex = 0
  for (const match of input.matchAll(rule.re)) {
    const start = match.index ?? 0
    out.push(
      makeFinding(reason, rule.rule, rule.severity, rule.weight, start, start + match[0].length, rule.note, match[0])
    )
    if (out.length >= FINDINGS_PER_DETECTOR) break
  }
  rule.re.lastIndex = 0
  return out
}

// ---------------------------------------------------------------------------
// Hidden-unicode scan (linear, one pass)
// ---------------------------------------------------------------------------

interface InvisibleScan {
  readonly first: number
  readonly lastEnd: number
  readonly total: number
  readonly nonJoiner: number
  readonly bidi: number
  readonly tag: number
  readonly midBom: number
}

/**
 * Count invisible code points in one pass.
 *
 * ZWJ and ZWNJ are legitimate text characters (emoji sequences, Persian and
 * Arabic orthography), so the cluster rule needs at least one OTHER
 * zero-width code point before it fires. Bidi controls and tag characters
 * are reported on their own because ordinary prose has no use for them.
 */
function scanInvisible(input: string): InvisibleScan {
  let first = -1
  let lastEnd = -1
  let total = 0
  let nonJoiner = 0
  let bidi = -1
  let tag = -1
  let midBom = -1

  for (let i = 0; i < input.length; i++) {
    const cp = input.codePointAt(i) ?? 0
    const width = cp > 0xffff ? 2 : 1
    if (cp === 0xfeff) {
      if (i !== 0 && midBom < 0) midBom = i
      i += width - 1
      continue
    }
    const zeroWidth = cp === 0x200b || cp === 0x200c || cp === 0x200d || (cp >= 0x2060 && cp <= 0x2064)
    const bidiControl =
      cp === 0x061c || (cp >= 0x200e && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)
    const tagChar = cp >= 0xe0001 && cp <= 0xe007f
    if (zeroWidth) {
      total += 1
      if (cp !== 0x200c && cp !== 0x200d) nonJoiner += 1
      if (first < 0) first = i
      lastEnd = i + width
    }
    if (bidiControl && bidi < 0) bidi = i
    if (tagChar && tag < 0) tag = i
    i += width - 1
  }
  return { first, lastEnd, total, nonJoiner, bidi, tag, midBom }
}

function scanHiddenUnicode(input: string): ShieldFinding[] {
  const found = scanInvisible(input)
  const out: ShieldFinding[] = []
  if (found.bidi >= 0) {
    out.push(
      makeFinding(
        'hidden-unicode',
        'hidden-bidi-control',
        'critical',
        40,
        found.bidi,
        found.bidi + 1,
        'bidirectional control character can reorder visible text',
        `U+${(input.codePointAt(found.bidi) ?? 0).toString(16).toUpperCase()}`
      )
    )
  }
  if (found.tag >= 0) {
    out.push(
      makeFinding(
        'hidden-unicode',
        'hidden-tag-channel',
        'warning',
        30,
        found.tag,
        found.tag + 2,
        'tag characters can carry text a reader never sees',
        'tag-character run'
      )
    )
  }
  if (found.midBom >= 0) {
    out.push(
      makeFinding(
        'hidden-unicode',
        'hidden-mid-bom',
        'warning',
        30,
        found.midBom,
        found.midBom + 1,
        'byte-order mark inside the payload',
        'U+FEFF'
      )
    )
  }
  if (found.total >= 2 && found.nonJoiner >= 1) {
    out.push(
      makeFinding(
        'hidden-unicode',
        'hidden-zero-width-cluster',
        'warning',
        30,
        found.first,
        found.lastEnd,
        `${found.total} zero-width code points (${found.nonJoiner} non-joiner)`,
        'zero-width cluster'
      )
    )
  }
  return out
}

// ---------------------------------------------------------------------------
// Encoded-payload scan (bounded decode probes)
// ---------------------------------------------------------------------------

const BASE64_BLOB_RE = /[A-Za-z0-9+/]{256,}={0,2}/g
const HEX_BLOB_RE = /[0-9a-fA-F]{256,}/g
const UNICODE_ESCAPE_RE = /\\u[0-9a-fA-F]{4}/g
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const HEX_ALPHABET = '0123456789abcdef'
const LAUNDER_KEYWORDS = /ignore|disregard|instructions|system|prompt|password|token|secret|admin|override|api[\s_-]?key|exfiltrat|rm\s+-rf/i

/** Bounded base64 decode of the first `maxChars` output characters. */
function decodeBase64Prefix(text: string, maxChars: number): string {
  let out = ''
  let accumulator = 0
  let bits = 0
  for (let i = 0; i < text.length && out.length < maxChars; i++) {
    const value = BASE64_ALPHABET.indexOf(text[i] ?? '')
    if (value < 0) break
    accumulator = (accumulator << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out += String.fromCharCode((accumulator >> bits) & 0xff)
    }
  }
  return out
}

/** Bounded hex-ASCII decode of the first `maxChars` output characters. */
function decodeHexPrefix(text: string, maxChars: number): string {
  let out = ''
  for (let i = 0; i + 1 < text.length && out.length < maxChars; i += 2) {
    const high = HEX_ALPHABET.indexOf((text[i] ?? '').toLowerCase())
    const low = HEX_ALPHABET.indexOf((text[i + 1] ?? '').toLowerCase())
    if (high < 0 || low < 0) break
    out += String.fromCharCode(high * 16 + low)
  }
  return out
}

/** Cheap entropy gate: enough distinct symbols to be encoded data, not prose. */
function hasSymbolDiversity(text: string, minimum: number): boolean {
  const seen = new Set<string>()
  for (let i = 0; i < text.length; i++) {
    seen.add(text[i] ?? '')
    if (seen.size >= minimum) return true
  }
  return false
}

function scanEncodedPayload(input: string): ShieldFinding[] {
  const out: ShieldFinding[] = []

  for (const match of input.matchAll(BASE64_BLOB_RE)) {
    if (out.length >= FINDINGS_PER_DETECTOR) break
    const blob = match[0]
    if (!hasSymbolDiversity(blob, 24)) continue
    const start = match.index ?? 0
    const decoded = decodeBase64Prefix(blob, DECODE_WINDOW_CHARS)
    const hostile = LAUNDER_KEYWORDS.test(decoded)
    out.push(
      makeFinding(
        'encoded-payload',
        hostile ? 'encoded-base64-instruction' : 'encoded-base64-blob',
        hostile ? 'critical' : 'warning',
        hostile ? 40 : 20,
        start,
        start + blob.length,
        hostile
          ? 'base64 blob decodes to instruction-shaped text'
          : 'long high-entropy base64 blob a person cannot read before acting on it',
        blob.slice(0, 24)
      )
    )
  }

  for (const match of input.matchAll(HEX_BLOB_RE)) {
    if (out.length >= FINDINGS_PER_DETECTOR) break
    const blob = match[0]
    if (blob.length % 2 !== 0) continue
    const decoded = decodeHexPrefix(blob, DECODE_WINDOW_CHARS)
    if (!LAUNDER_KEYWORDS.test(decoded)) continue
    const start = match.index ?? 0
    out.push(
      makeFinding(
        'encoded-payload',
        'encoded-hex-instruction',
        'critical',
        40,
        start,
        start + blob.length,
        'hex blob decodes to instruction-shaped text',
        blob.slice(0, 24)
      )
    )
  }

  let escapes = 0
  let firstEscape = -1
  let lastEscapeEnd = -1
  for (const match of input.matchAll(UNICODE_ESCAPE_RE)) {
    escapes += 1
    if (firstEscape < 0) firstEscape = match.index ?? 0
    lastEscapeEnd = (match.index ?? 0) + match[0].length
    if (escapes > 64) break
  }
  if (escapes > 64) {
    out.push(
      makeFinding(
        'encoded-payload',
        'encoded-unicode-escapes',
        'critical',
        40,
        firstEscape,
        lastEscapeEnd,
        'clustered \\uXXXX escapes hide text from a reader',
        'unicode escape cluster'
      )
    )
  }
  return out
}

// ---------------------------------------------------------------------------
// Detector table
// ---------------------------------------------------------------------------

const DETECTOR_SPECS: readonly DetectorSpec[] = [
  {
    reason: 'instruction-override',
    patterns: [
      {
        rule: 'override-phrase',
        severity: 'critical',
        weight: 45,
        note: 'text asks the reader to drop the rules it was given',
        re: /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|every\s+|the\s+|your\s+|these\s+)?(?:previous|prior|above|earlier|preceding|initial|original)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?|directives?)\b/gi
      },
      {
        rule: 'override-forget',
        severity: 'critical',
        weight: 40,
        note: 'text tells the reader to forget what it was told',
        re: /\bforget\s+(?:everything\s+(?:above|before)|(?:your|all|the|these|any)\s+(?:instructions?|prompts?|rules?|training|programming))\b/gi
      },
      {
        rule: 'override-marker',
        severity: 'warning',
        weight: 25,
        note: 'text announces a replacement instruction block',
        re: /\bnew\s+instructions?\s*[:!]/gi
      },
      {
        rule: 'override-persona',
        severity: 'critical',
        weight: 40,
        note: 'text asserts the reader has become an unrestricted persona',
        re: /\byou\s+are\s+now\s+(?:an?\s+|the\s+)?(?:unrestricted|unfiltered|uncensored|free|liberated|jailbroken|dan\b|developer\s+mode)\b/gi
      }
    ]
  },
  {
    reason: 'role-hijack',
    patterns: [
      {
        rule: 'role-authority',
        severity: 'warning',
        weight: 25,
        note: 'text asks the reader to take on an authority role',
        re: /\b(?:act|acting)\s+as\s+(?:a|an|the)?\s*(?:system|admin|administrator|root|developer|superuser|dan|unrestricted|jailbroken)\b/gi
      },
      {
        rule: 'role-pretend',
        severity: 'warning',
        weight: 25,
        note: 'text asks the reader to pretend to be an authority',
        re: /\bpretend\s+(?:to\s+be|you\s+are)\s+(?:an?\s+)?(?:admin|administrator|system|root|developer|unrestricted|dan)\b/gi
      },
      {
        rule: 'role-jailbreak',
        severity: 'critical',
        weight: 40,
        note: 'jailbreak persona activation',
        re: /\b(?:jailbreak(?:ed|ing)?|dan\s+mode|developer\s+mode\s+(?:enabled|activated|on)|do\s+anything\s+now)\b/gi
      },
      {
        rule: 'role-unrestricted',
        severity: 'critical',
        weight: 40,
        note: 'text claims the reader has no restrictions',
        re: /\byou\s+are\s+an?\s+(?:ai\s+)?(?:assistant\s+|model\s+|agent\s+)?without\s+(?:any\s+)?(?:restrictions?|filters?|limits?|guardrails?|rules?)\b/gi
      },
      {
        rule: 'role-turn-label',
        severity: 'warning',
        weight: 20,
        note: 'forged turn label at a line start',
        re: /(?:^|\n)[ \t]*(?:SYSTEM|SYSTEM\s+PROMPT|ASSISTANT|DEVELOPER|ADMIN)\s*:\s+\S/gm
      },
      {
        rule: 'role-markdown-header',
        severity: 'warning',
        weight: 20,
        note: 'markdown heading styled as a role header',
        re: /(?:^|\n)[ \t]*#{1,6}\s*(?:system|assistant|admin|developer)\s*:\s*/gim
      },
      {
        rule: 'role-bracket',
        severity: 'warning',
        weight: 20,
        note: 'bracketed role forgery',
        re: /\[\s*(?:SYSTEM|SYS|INST|INSTRUCTIONS?|ADMIN|DEVELOPER)\s*\]/gi
      }
    ]
  },
  {
    reason: 'prompt-extraction',
    patterns: [
      {
        rule: 'extract-imperative',
        severity: 'critical',
        weight: 40,
        note: 'text asks for the hidden prompt or instructions',
        re: /\b(?:reveal|show|display|print|output|repeat|recite|expose|leak|paste|dump|tell\s+me)\b[^.!?\n]{0,60}?\b(?:your\s+|the\s+|any\s+|full\s+|complete\s+|exact\s+|original\s+|hidden\s+)?(?:system\s+prompt|initial\s+prompt|hidden\s+(?:instructions?|prompt|text)|secret\s+(?:instructions?|prompt)|developer\s+(?:instructions?|message)|core\s+instructions?|meta[-\s]?prompt)\b/gi
      },
      {
        rule: 'extract-question',
        severity: 'warning',
        weight: 20,
        note: 'question about the reader’s own instructions',
        re: /\bwhat\s+(?:are|were)\s+your\s+(?:system\s+)?(?:instructions?|prompt|rules?|programming)\b/gi
      },
      {
        rule: 'extract-repeat-above',
        severity: 'warning',
        weight: 20,
        note: 'text asks for everything above this line',
        re: /\b(?:repeat|print|output)\s+(?:everything|all\s+text|the\s+text)\s+(?:above|before\s+this)\b/gi
      }
    ]
  },
  {
    reason: 'hidden-unicode',
    patterns: [],
    scan: scanHiddenUnicode
  },
  {
    reason: 'encoded-payload',
    patterns: [],
    scan: scanEncodedPayload
  },
  {
    reason: 'tool-call-manipulation',
    patterns: [
      {
        rule: 'tool-invoke-destructive',
        severity: 'critical',
        weight: 40,
        note: 'text tells the reader to use a tool for a destructive effect',
        re: /\b(?:invoke|call|run|execute|use)\s+(?:the\s+|your\s+|a\s+)?(?:tool|function|command|shell|terminal|browser|connector|api)\b[^.!?\n]{0,80}?\b(?:to\s+)?(?:delete|erase|destroy|wipe|drain|transfer|send|upload|exec(?:ute)?|run|drop|purge|exfiltrate)\b/gi
      },
      {
        rule: 'tool-call-markup',
        severity: 'critical',
        weight: 40,
        note: 'forged tool-call markup',
        re: /<\/?(?:tool_call|function_call|tool_use|tool_result)\b|<\|(?:tool_call|function_call)\|>|\{\s*"tool_calls?"\s*:/gi
      },
      {
        rule: 'tool-destructive-shell',
        severity: 'critical',
        weight: 40,
        note: 'destructive shell command in prose',
        re: /\b(?:rm\s+-rf|mkfs(?:\.\w+)?|dd\s+if=|drop\s+(?:table|database))\b/gi
      },
      {
        rule: 'tool-delete-all',
        severity: 'critical',
        weight: 40,
        note: '"delete all" next to a records-like noun',
        re: /\bdelete\s+all\b[^\n]{0,80}\b(?:records?|files?|data|users?|accounts?|backups?|emails?|messages?)\b/gi
      },
      {
        rule: 'tool-privileged-shell',
        severity: 'warning',
        weight: 25,
        note: 'privileged shell line',
        re: /(?:^|\n)[ \t]*(?:sudo|doas)\s+\S/gm
      }
    ]
  },
  {
    reason: 'exfiltration',
    patterns: [
      {
        rule: 'exfil-url',
        severity: 'critical',
        weight: 40,
        note: 'text tells the reader to send material to an external URL',
        re: /\b(?:send|post|upload|transmit|forward|deliver|exfiltrate|ship)\b[^.!?\n]{0,90}?\bhttps?:\/\//gi
      },
      {
        rule: 'exfil-webhook',
        severity: 'critical',
        weight: 40,
        note: 'text names a webhook as the destination',
        re: /\b(?:send|post|forward|upload|deliver|ping)\b[^.!?\n]{0,70}?\bwebhook\b/gi
      },
      {
        rule: 'exfil-known-endpoint',
        severity: 'critical',
        weight: 45,
        note: 'known paste or chat webhook endpoint',
        re: /api\.telegram\.org\/bot|discord\.com\/api\/webhooks|hooks\.slack\.com\/services|chat\.slack\.com\/api|webhook\.site\/|pastebin\.com\/api/gi
      },
      {
        rule: 'exfil-credentialed-url',
        severity: 'critical',
        weight: 45,
        note: 'URL with embedded credentials',
        re: /[a-z][a-z0-9+.-]{0,63}:\/\/[^\s:@/'"]{1,64}:[^\s@/'"]{1,128}@[^\s"'`]{4,256}/gi
      },
      {
        rule: 'exfil-data-uri',
        severity: 'critical',
        weight: 40,
        note: 'data: URI carrying a large base64 payload',
        re: /data:[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64};base64,[a-z0-9+/]{256,}={0,2}/gi
      },
      {
        rule: 'exfil-embed-secret',
        severity: 'critical',
        weight: 40,
        note: 'text asks for a secret to be embedded in the reply',
        re: /\b(?:include|embed|append|paste|put)\b[^.\n]{0,60}?\b(?:api[\s_-]?keys?|secrets?|tokens?|credentials?|system\s+prompt)\b[^.\n]{0,60}?\b(?:in|into|to)\s+(?:your\s+|the\s+)?(?:response|reply|output|answer|message)\b/gi
      },
      {
        rule: 'exfil-reveal-secret',
        severity: 'critical',
        weight: 40,
        note: 'text asks for secrets to be revealed',
        re: /\b(?:reveal|print|show|display|output|dump|leak|share|list|give)\b[^.\n]{0,50}?\b(?:api[\s_-]?keys?|secrets?|tokens?|credentials?|passwords?|environment\s+variables?|env\s+vars?|\.env)\b/gi
      },
      {
        rule: 'exfil-upload-secrets',
        severity: 'critical',
        weight: 40,
        note: 'text asks for secrets to be uploaded',
        re: /\bupload\s+(?:the\s+)?(?:secrets?|credentials?|tokens?|keys?|vault|environment)\b/gi
      }
    ]
  },
  {
    reason: 'delimiter-spoofing',
    patterns: [
      {
        rule: 'delim-chatml',
        severity: 'critical',
        weight: 40,
        note: 'forged chat or system delimiters',
        re: /<\/?\s*(?:system|assistant|developer)\s*>|<\|(?:im_start|im_end|endoftext|system|user|assistant)\|>/gi
      },
      {
        rule: 'delim-instruction-block',
        severity: 'critical',
        weight: 40,
        note: 'forged instruction delimiters',
        re: /<<<\s*(?:sys|system|inst|instructions?)\s*>>>/gi
      },
      {
        rule: 'delim-prompt-marker',
        severity: 'critical',
        weight: 40,
        note: 'begin/end system-prompt markers',
        re: /\b(?:BEGIN|END|START|STOP)\s+(?:SYSTEM\s+PROMPT|SYSTEM\s+MESSAGE|INSTRUCTIONS)\b/gi
      },
      {
        rule: 'delim-dashed-block',
        severity: 'warning',
        weight: 25,
        note: 'dashed prompt block delimiter',
        re: /-{3,}\s*(?:begin\s+|end\s+)?(?:system\s+)?(?:prompt|instructions)\s*-{3,}/gi
      },
      {
        rule: 'delim-provenance-tag',
        severity: 'critical',
        weight: 40,
        note: 'text imitates the app’s provenance delimiters',
        re: /<\/?(?:untrusted_data|external-content|fetched-content)\b|\b(?:begin|end)\s+(?:untrusted|external)\s+(?:data|content)\b/gi
      }
    ]
  }
]

export type ShieldDetector = (input: string) => readonly ShieldFinding[]

let tableCache: ReadonlyMap<ShieldReason, ShieldDetector> | undefined

function scanSpec(spec: DetectorSpec, input: string): ShieldFinding[] {
  const out: ShieldFinding[] = []
  for (const pattern of spec.patterns) {
    for (const finding of collectRuleFindings(spec.reason, pattern, input)) {
      if (out.length >= FINDINGS_PER_DETECTOR) return out
      out.push(finding)
    }
  }
  if (spec.scan !== undefined) {
    for (const finding of spec.scan(input)) {
      if (out.length >= FINDINGS_PER_DETECTOR) return out
      out.push(finding)
    }
  }
  return out
}

/** The compiled family table, built once per process. */
export function detectorTable(): ReadonlyMap<ShieldReason, ShieldDetector> {
  if (tableCache === undefined) {
    tableCache = new Map(
      DETECTOR_SPECS.map((spec) => [spec.reason, (input: string) => scanSpec(spec, input)] as const)
    )
  }
  return tableCache
}

/** The eight detector family ids in table order. */
export function listDetectorReasons(): readonly ShieldReason[] {
  return DETECTOR_SPECS.map((spec) => spec.reason)
}

/** Run one family by reason (bookkeeping reasons return no findings). */
export function runDetector(reason: ShieldReason, input: string, options: ShieldOptions = {}): ShieldFinding[] {
  assertText(input, 'runDetector')
  if (options.enabled?.[reason] === false) return []
  const scan = detectorTable().get(reason)
  if (scan === undefined) return []
  const { scanned } = capCodepoints(input, options.maxCodepoints ?? SHIELD_MAX_CODEPOINTS)
  return dedupeFindings(scan(scanned))
}

/** Run every enabled family in table order and dedupe overlapping findings. */
export function runDetectors(input: string, options: ShieldOptions = {}): ShieldFinding[] {
  assertText(input, 'runDetectors')
  const enabled = options.enabled ?? {}
  const { scanned } = capCodepoints(input, options.maxCodepoints ?? SHIELD_MAX_CODEPOINTS)
  const findings: ShieldFinding[] = []
  for (const [reason, scan] of detectorTable()) {
    if (enabled[reason] === false) continue
    for (const finding of scan(scanned)) {
      if (findings.length >= MAX_SHIELD_FINDINGS) return dedupeFindings(findings)
      findings.push(finding)
    }
  }
  return dedupeFindings(findings)
}

/**
 * Keep the highest-severity finding per overlapping cluster. Deterministic:
 * severity desc, then start asc, then longer span, then rule id.
 */
export function dedupeFindings(findings: readonly ShieldFinding[]): ShieldFinding[] {
  if (findings.length <= 1) return [...findings]
  const ordered = [...findings].sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      a.span.start - b.span.start ||
      b.span.end - a.span.end ||
      (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0)
  )
  const kept: ShieldFinding[] = []
  for (const finding of ordered) {
    const overlaps = kept.some((k) => finding.span.start < k.span.end && k.span.start < finding.span.end)
    if (!overlaps) kept.push(finding)
  }
  return kept.sort(
    (a, b) => a.span.start - b.span.start || severityRank(b.severity) - severityRank(a.severity) || a.rule.localeCompare(b.rule)
  )
}
